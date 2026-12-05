/**
 * api.js - Backend Communication Gateway via text/plain POST (No CORS preflight)
 */

const Api = {
  _inflight: new Map(),
  _cache: new Map(),
  CACHE_TTL_MS: 45000,
  CACHEABLE_ACTIONS: new Set([
    'admin:branches',
    'admin:categories',
    'admin:units',
    'admin:configs',
    'admin:roles',
    'admin:printProfiles'
  ]),
  MUTATING_KEYWORDS: [
    'save', 'delete', 'create', 'void', 'open',
    'checkout', 'receive', 'adjust', 'transfer', 'reset', 'restore',
    ':closeday', ':closedrawer'
  ],

  _isMutating(action) {
    const lower = String(action || '').toLowerCase();
    return this.MUTATING_KEYWORDS.some(kw => lower.includes(kw));
  },

  invalidateCache(prefix) {
    if (!prefix) {
      this._cache.clear();
      return;
    }
    for (const key of this._cache.keys()) {
      if (key.startsWith(prefix)) {
        this._cache.delete(key);
      }
    }
  },

  async call(action, data = {}) {
    if (!CONFIG.API_URL) {
      UI.showToast('กรุณาระบุ URL ของ Google Apps Script Web App ในการตั้งค่าก่อนเริ่มใช้งาน', 'warning');
      return { ok: false, error: 'NO_API_URL', message: 'ไม่ได้ตั้งค่า API URL' };
    }

    const reqKey = action + JSON.stringify(data || {});
    const isMutating = this._isMutating(action);
    const isCacheable = this.CACHEABLE_ACTIONS.has(action);

    if (isMutating) {
      this.invalidateCache();
    } else if (isCacheable) {
      const cached = this._cache.get(reqKey);
      if (cached) {
        if (Date.now() < cached.expiresAt) {
          return cached.value;
        }
        this._cache.delete(reqKey);
      }
    }

    const shouldDedupe = !isMutating && action !== 'login' && action !== 'auth:logout' && action !== 'auth:switchBranch';
    if (shouldDedupe && this._inflight.has(reqKey)) {
      return this._inflight.get(reqKey);
    }

    const payload = {
      action: action,
      token: Auth.getToken() || '',
      data: data
    };

    const runFetch = (async () => {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 30000);

      try {
        const response = await fetch(CONFIG.API_URL, {
          method: 'POST',
          headers: {
            'Content-Type': 'text/plain;charset=utf-8'
          },
          body: JSON.stringify(payload),
          signal: controller.signal
        });

        if (!response.ok) {
          throw new Error(`HTTP Error: ${response.status} ${response.statusText}`);
        }

        const result = await response.json();

        if (result && result.error === 'UNAUTHORIZED') {
          Auth.clearSession();
          Router.navigate('login');
          UI.showToast('เซสชันการเข้าสู่ระบบหมดอายุ กรุณาเข้าสู่ระบบใหม่', 'warning');
        } else if (isCacheable && result && result.ok !== false && !result.error) {
          this._cache.set(reqKey, {
            value: result,
            expiresAt: Date.now() + this.CACHE_TTL_MS
          });
        }

        return result;
      } catch (err) {
        console.error(`API Call failed [${action}]:`, err);
        const isTimeout = err && err.name === 'AbortError';
        const message = isTimeout ? 'การเชื่อมต่อหมดเวลา (30 วินาที)' : err.message;
        UI.showToast(`การเชื่อมต่อเซิร์ฟเวอร์ล้มเหลว: ${message}`, 'error');
        return { ok: false, error: isTimeout ? 'TIMEOUT' : 'NETWORK_ERROR', message };
      } finally {
        clearTimeout(timeoutId);
        if (shouldDedupe) {
          this._inflight.delete(reqKey);
        }
      }
    })();

    if (shouldDedupe) {
      this._inflight.set(reqKey, runFetch);
    }

    return runFetch;
  },

  setApiUrl(url) {
    if (!url) return;
    const cleanUrl = url.trim();
    CONFIG.API_URL = cleanUrl;
    localStorage.setItem(CONFIG.STORAGE_KEYS.API_URL, cleanUrl);
    UI.showToast('บันทึก Web App API URL เรียบร้อยแล้ว', 'success');
  }
};
