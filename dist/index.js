const CONSENT_KEY = 'obs_consent_analytics';
const VISITOR_KEY = 'obs_visitor_id';
const SESSION_KEY = 'obs_session_id';
const USER_KEY = 'obs_user_key';
function uuid() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return crypto.randomUUID();
    }
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (char) => {
        const random = (Math.random() * 16) | 0;
        const value = char === 'x' ? random : (random & 0x3) | 0x8;
        return value.toString(16);
    });
}
async function sha256(value) {
    if (typeof crypto === 'undefined' || !crypto.subtle) {
        return `legacy_${btoa(value).slice(0, 32)}`;
    }
    const data = new TextEncoder().encode(value);
    const digest = await crypto.subtle.digest('SHA-256', data);
    return Array.from(new Uint8Array(digest))
        .map((byte) => byte.toString(16).padStart(2, '0'))
        .join('');
}
function readConsent() {
    try {
        return {
            analytics: localStorage.getItem(CONSENT_KEY) === '1',
        };
    }
    catch {
        return { analytics: false };
    }
}
function writeConsent(analytics) {
    try {
        localStorage.setItem(CONSENT_KEY, analytics ? '1' : '0');
    }
    catch {
        // Ignore storage failures; monitoring must not break the host app.
    }
}
function getOrCreateId(storage, key) {
    try {
        const existing = storage.getItem(key);
        if (existing) {
            return existing;
        }
        const created = uuid();
        storage.setItem(key, created);
        return created;
    }
    catch {
        return uuid();
    }
}
function rateWebVital(name, value) {
    const thresholds = {
        LCP: [2500, 4000],
        INP: [200, 500],
        CLS: [0.1, 0.25],
        FCP: [1800, 3000],
        TTFB: [800, 1800],
    };
    const [good, poor] = thresholds[name];
    if (value <= good) {
        return 'good';
    }
    if (value <= poor) {
        return 'needs-improvement';
    }
    return 'poor';
}
export class ObservabilityBrowser {
    constructor(options) {
        this.queue = [];
        this.flushTimer = null;
        this.started = false;
        this.webVitalsStarted = false;
        this.vitalObservers = [];
        this.reportedVitals = new Set();
        this.clsValue = 0;
        this.inpValue = 0;
        this.lcpValue = null;
        this.onVisibilityChange = null;
        this.endpoint = options.endpoint;
        this.projectKey = options.projectKey;
        this.environment = options.environment ?? 'production';
        this.autoPageViews = options.autoPageViews ?? true;
        this.captureJsErrors = options.captureJsErrors ?? true;
        this.captureWebVitals = options.captureWebVitals ?? true;
        this.consent = readConsent();
        const flushIntervalMs = options.flushIntervalMs ?? 5000;
        if (typeof window !== 'undefined') {
            this.flushTimer = setInterval(() => {
                void this.flush();
            }, flushIntervalMs);
        }
    }
    start() {
        if (this.started || typeof window === 'undefined') {
            return this;
        }
        this.started = true;
        if (this.autoPageViews) {
            this.trackPageView();
            window.addEventListener('popstate', () => this.trackPageView());
            const originalPushState = history.pushState.bind(history);
            history.pushState = (...args) => {
                originalPushState(...args);
                this.trackPageView();
            };
        }
        if (this.captureJsErrors) {
            window.addEventListener('error', (event) => {
                this.trackJsError({
                    message: event.message || 'Script error',
                    filename: event.filename || undefined,
                    lineno: event.lineno || undefined,
                    colno: event.colno || undefined,
                    stack: event.error instanceof Error ? event.error.stack : undefined,
                });
            });
            window.addEventListener('unhandledrejection', (event) => {
                const reason = event.reason;
                const message = reason instanceof Error
                    ? reason.message
                    : typeof reason === 'string'
                        ? reason
                        : 'Unhandled promise rejection';
                this.trackJsError({
                    message,
                    stack: reason instanceof Error ? reason.stack : undefined,
                });
            });
        }
        this.maybeCaptureWebVitals();
        return this;
    }
    getConsent() {
        return { ...this.consent };
    }
    setConsent(analytics) {
        writeConsent(analytics);
        this.consent = { analytics };
        if (!analytics) {
            this.queue.length = 0;
            this.stopWebVitals();
            return;
        }
        this.maybeCaptureWebVitals();
    }
    async identify(externalUserId) {
        if (!this.consent.analytics || !externalUserId) {
            return;
        }
        const userKey = await sha256(externalUserId);
        try {
            localStorage.setItem(USER_KEY, userKey);
        }
        catch {
            // Ignore storage failures.
        }
    }
    trackPageView(overrides = {}) {
        if (!this.consent.analytics || typeof window === 'undefined') {
            return;
        }
        this.enqueue({
            type: 'page_view',
            occurred_at: new Date().toISOString(),
            trace_id: overrides.traceId ?? null,
            payload: {
                ...this.identityPayload(),
                url: overrides.url ?? window.location.href,
                path: overrides.path ?? window.location.pathname,
                title: overrides.title ?? document.title,
                referrer: overrides.referrer ?? (document.referrer || null),
                device: this.devicePayload(),
                consent: { analytics: true },
            },
        });
    }
    trackJsError(error) {
        if (!this.consent.analytics) {
            return;
        }
        this.enqueue({
            type: 'js_error',
            occurred_at: new Date().toISOString(),
            trace_id: error.traceId ?? null,
            fingerprint: undefined,
            payload: {
                ...this.identityPayload(),
                message: error.message,
                filename: error.filename ?? null,
                lineno: error.lineno ?? null,
                colno: error.colno ?? null,
                stack: error.stack ?? null,
                device: this.devicePayload(),
                consent: { analytics: true },
            },
        });
    }
    track(name, properties = {}, traceId) {
        if (!this.consent.analytics || !name) {
            return;
        }
        this.enqueue({
            type: 'business',
            occurred_at: new Date().toISOString(),
            trace_id: traceId ?? null,
            payload: {
                ...this.identityPayload(),
                name,
                properties,
                consent: { analytics: true },
            },
        });
    }
    /**
     * Hook Inertia navigations and optional React error boundary helpers for monitored apps.
     */
    installInertiaHooks(router) {
        if (typeof window === 'undefined') {
            return this;
        }
        if (router && typeof router.on === 'function') {
            router.on('navigate', (event) => {
                const path = event.detail?.page?.url;
                this.trackPageView(path ? { path, url: window.location.origin + path } : {});
            });
        }
        window.addEventListener('inertia:navigate', ((event) => {
            const custom = event;
            const path = custom.detail?.page?.url;
            this.trackPageView(path ? { path, url: window.location.origin + path } : {});
        }));
        return this;
    }
    captureReactError(error, componentStack) {
        this.trackJsError({
            message: error.message || 'React render error',
            stack: [error.stack, componentStack].filter(Boolean).join('\n'),
        });
    }
    async flush() {
        if (!this.consent.analytics || this.queue.length === 0 || !this.projectKey) {
            return;
        }
        const events = this.queue.splice(0, this.queue.length);
        try {
            await fetch(this.endpoint, {
                method: 'POST',
                headers: {
                    Accept: 'application/json',
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${this.projectKey}`,
                },
                body: JSON.stringify({
                    schema_version: '1',
                    environment: this.environment,
                    sdk: {
                        name: 'browser-connector',
                        version: '0.1.0',
                    },
                    sent_at: new Date().toISOString(),
                    idempotency_key: uuid(),
                    events,
                }),
                keepalive: true,
            });
        }
        catch {
            // Monitoring must never break the host application.
            this.queue.unshift(...events);
        }
    }
    destroy() {
        if (this.flushTimer) {
            clearInterval(this.flushTimer);
            this.flushTimer = null;
        }
        this.stopWebVitals();
    }
    maybeCaptureWebVitals() {
        if (this.webVitalsStarted
            || !this.captureWebVitals
            || !this.consent.analytics
            || typeof window === 'undefined'
            || typeof PerformanceObserver === 'undefined') {
            return;
        }
        this.webVitalsStarted = true;
        this.observeVital('largest-contentful-paint', (entries) => {
            const last = entries[entries.length - 1];
            if (last) {
                this.lcpValue = last.startTime;
            }
        });
        this.observeVital('layout-shift', (entries) => {
            for (const entry of entries) {
                const shift = entry;
                if (!shift.hadRecentInput && typeof shift.value === 'number') {
                    this.clsValue += shift.value;
                }
            }
        });
        this.observeVital('paint', (entries) => {
            for (const entry of entries) {
                if (entry.name === 'first-contentful-paint') {
                    this.emitVital('FCP', entry.startTime);
                }
            }
        });
        this.observeVital('event', (entries) => {
            for (const entry of entries) {
                if (entry.duration > this.inpValue) {
                    this.inpValue = entry.duration;
                }
            }
        }, 40);
        this.captureNavigationTiming();
        this.onVisibilityChange = () => {
            if (document.visibilityState === 'hidden') {
                this.flushPendingVitals();
            }
        };
        document.addEventListener('visibilitychange', this.onVisibilityChange);
        window.addEventListener('pagehide', this.onVisibilityChange);
    }
    stopWebVitals() {
        for (const observer of this.vitalObservers) {
            observer.disconnect();
        }
        this.vitalObservers = [];
        this.webVitalsStarted = false;
        if (this.onVisibilityChange && typeof document !== 'undefined') {
            document.removeEventListener('visibilitychange', this.onVisibilityChange);
        }
        if (this.onVisibilityChange && typeof window !== 'undefined') {
            window.removeEventListener('pagehide', this.onVisibilityChange);
        }
        this.onVisibilityChange = null;
    }
    observeVital(type, onEntries, durationThreshold) {
        try {
            const observer = new PerformanceObserver((list) => {
                onEntries(list.getEntries());
            });
            const options = {
                type,
                buffered: true,
            };
            if (durationThreshold !== undefined) {
                options.durationThreshold = durationThreshold;
            }
            observer.observe(options);
            this.vitalObservers.push(observer);
        }
        catch {
            // This browser does not expose the entry type.
        }
    }
    captureNavigationTiming() {
        if (typeof performance === 'undefined' || typeof performance.getEntriesByType !== 'function') {
            return;
        }
        const navigation = performance.getEntriesByType('navigation')[0];
        if (!navigation || typeof navigation.responseStart !== 'number') {
            return;
        }
        this.emitVital('TTFB', navigation.responseStart);
    }
    flushPendingVitals() {
        if (this.lcpValue !== null) {
            this.emitVital('LCP', this.lcpValue);
        }
        this.emitVital('CLS', this.clsValue);
        if (this.inpValue > 0) {
            this.emitVital('INP', this.inpValue);
        }
        void this.flush();
    }
    emitVital(name, value) {
        if (!this.consent.analytics || this.reportedVitals.has(name) || typeof window === 'undefined') {
            return;
        }
        this.reportedVitals.add(name);
        const rounded = name === 'CLS' ? Math.round(value * 10000) / 10000 : Math.round(value);
        const navigation = this.navigationType();
        this.enqueue({
            type: 'web_vital',
            occurred_at: new Date().toISOString(),
            trace_id: null,
            payload: {
                ...this.identityPayload(),
                name,
                value: rounded,
                rating: rateWebVital(name, rounded),
                path: window.location.pathname,
                navigation_type: navigation,
                consent: { analytics: true },
            },
        });
    }
    navigationType() {
        if (typeof performance === 'undefined' || typeof performance.getEntriesByType !== 'function') {
            return null;
        }
        const navigation = performance.getEntriesByType('navigation')[0];
        const type = navigation?.type;
        return typeof type === 'string' ? type.slice(0, 32) : null;
    }
    enqueue(event) {
        this.queue.push(event);
        if (this.queue.length >= 20) {
            void this.flush();
        }
    }
    identityPayload() {
        const visitorId = getOrCreateId(localStorage, VISITOR_KEY);
        const sessionId = getOrCreateId(sessionStorage, SESSION_KEY);
        let userKey = null;
        try {
            userKey = localStorage.getItem(USER_KEY);
        }
        catch {
            userKey = null;
        }
        return {
            session_id: sessionId,
            visitor_id: visitorId,
            user_key: userKey,
        };
    }
    devicePayload() {
        if (typeof window === 'undefined') {
            return {};
        }
        return {
            user_agent: navigator.userAgent,
            language: navigator.language,
            viewport_width: window.innerWidth,
            viewport_height: window.innerHeight,
        };
    }
}
export function createObservabilityBrowser(options) {
    return new ObservabilityBrowser(options);
}
