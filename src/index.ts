export type ConsentState = {
    analytics: boolean;
};

export type ObservabilityBrowserOptions = {
    endpoint: string;
    projectKey: string;
    environment?: string;
    autoPageViews?: boolean;
    captureJsErrors?: boolean;
    flushIntervalMs?: number;
};

type QueuedEvent = {
    type: 'page_view' | 'js_error' | 'business';
    occurred_at: string;
    trace_id?: string | null;
    fingerprint?: string | null;
    payload: Record<string, unknown>;
};

const CONSENT_KEY = 'obs_consent_analytics';
const VISITOR_KEY = 'obs_visitor_id';
const SESSION_KEY = 'obs_session_id';
const USER_KEY = 'obs_user_key';

function uuid(): string {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return crypto.randomUUID();
    }

    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (char) => {
        const random = (Math.random() * 16) | 0;
        const value = char === 'x' ? random : (random & 0x3) | 0x8;

        return value.toString(16);
    });
}

async function sha256(value: string): Promise<string> {
    if (typeof crypto === 'undefined' || ! crypto.subtle) {
        return `legacy_${btoa(value).slice(0, 32)}`;
    }

    const data = new TextEncoder().encode(value);
    const digest = await crypto.subtle.digest('SHA-256', data);

    return Array.from(new Uint8Array(digest))
        .map((byte) => byte.toString(16).padStart(2, '0'))
        .join('');
}

function readConsent(): ConsentState {
    try {
        return {
            analytics: localStorage.getItem(CONSENT_KEY) === '1',
        };
    } catch {
        return { analytics: false };
    }
}

function writeConsent(analytics: boolean): void {
    try {
        localStorage.setItem(CONSENT_KEY, analytics ? '1' : '0');
    } catch {
        // Ignore storage failures; monitoring must not break the host app.
    }
}

function getOrCreateId(storage: Storage, key: string): string {
    try {
        const existing = storage.getItem(key);
        if (existing) {
            return existing;
        }

        const created = uuid();
        storage.setItem(key, created);

        return created;
    } catch {
        return uuid();
    }
}

export class ObservabilityBrowser {
    private readonly endpoint: string;
    private readonly projectKey: string;
    private readonly environment: string;
    private readonly autoPageViews: boolean;
    private readonly captureJsErrors: boolean;
    private readonly queue: QueuedEvent[] = [];
    private consent: ConsentState;
    private flushTimer: ReturnType<typeof setInterval> | null = null;
    private started = false;

    constructor(options: ObservabilityBrowserOptions) {
        this.endpoint = options.endpoint;
        this.projectKey = options.projectKey;
        this.environment = options.environment ?? 'production';
        this.autoPageViews = options.autoPageViews ?? true;
        this.captureJsErrors = options.captureJsErrors ?? true;
        this.consent = readConsent();

        const flushIntervalMs = options.flushIntervalMs ?? 5000;
        if (typeof window !== 'undefined') {
            this.flushTimer = setInterval(() => {
                void this.flush();
            }, flushIntervalMs);
        }
    }

    start(): this {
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
                const message =
                    reason instanceof Error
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

        return this;
    }

    getConsent(): ConsentState {
        return { ...this.consent };
    }

    setConsent(analytics: boolean): void {
        writeConsent(analytics);
        this.consent = { analytics };

        if (! analytics) {
            this.queue.length = 0;
        }
    }

    async identify(externalUserId: string): Promise<void> {
        if (! this.consent.analytics || ! externalUserId) {
            return;
        }

        const userKey = await sha256(externalUserId);

        try {
            localStorage.setItem(USER_KEY, userKey);
        } catch {
            // Ignore storage failures.
        }
    }

    trackPageView(overrides: Partial<{ url: string; path: string; title: string; referrer: string; traceId: string }> = {}): void {
        if (! this.consent.analytics || typeof window === 'undefined') {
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

    trackJsError(error: {
        message: string;
        filename?: string;
        lineno?: number;
        colno?: number;
        stack?: string;
        traceId?: string;
    }): void {
        if (! this.consent.analytics) {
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

    track(name: string, properties: Record<string, unknown> = {}, traceId?: string): void {
        if (! this.consent.analytics || ! name) {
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
    installInertiaHooks(router?: {
        on: (event: string, callback: (event: { detail?: { page?: { url?: string } } }) => void) => void;
    }): this {
        if (typeof window === 'undefined') {
            return this;
        }

        if (router && typeof router.on === 'function') {
            router.on('navigate', (event) => {
                const path = event.detail?.page?.url;
                this.trackPageView(path ? { path, url: window.location.origin + path } : {});
            });
        }

        window.addEventListener('inertia:navigate', ((event: Event) => {
            const custom = event as CustomEvent<{ page?: { url?: string } }>;
            const path = custom.detail?.page?.url;
            this.trackPageView(path ? { path, url: window.location.origin + path } : {});
        }) as EventListener);

        return this;
    }

    captureReactError(error: Error, componentStack?: string): void {
        this.trackJsError({
            message: error.message || 'React render error',
            stack: [error.stack, componentStack].filter(Boolean).join('\n'),
        });
    }

    async flush(): Promise<void> {
        if (! this.consent.analytics || this.queue.length === 0 || ! this.projectKey) {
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
                        name: 'observability-browser',
                        version: '0.1.0',
                    },
                    sent_at: new Date().toISOString(),
                    idempotency_key: uuid(),
                    events,
                }),
                keepalive: true,
            });
        } catch {
            // Monitoring must never break the host application.
            this.queue.unshift(...events);
        }
    }

    destroy(): void {
        if (this.flushTimer) {
            clearInterval(this.flushTimer);
            this.flushTimer = null;
        }
    }

    private enqueue(event: QueuedEvent): void {
        this.queue.push(event);

        if (this.queue.length >= 20) {
            void this.flush();
        }
    }

    private identityPayload(): Record<string, string | null> {
        const visitorId = getOrCreateId(localStorage, VISITOR_KEY);
        const sessionId = getOrCreateId(sessionStorage, SESSION_KEY);
        let userKey: string | null = null;

        try {
            userKey = localStorage.getItem(USER_KEY);
        } catch {
            userKey = null;
        }

        return {
            session_id: sessionId,
            visitor_id: visitorId,
            user_key: userKey,
        };
    }

    private devicePayload(): Record<string, string | number | null> {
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

export function createObservabilityBrowser(options: ObservabilityBrowserOptions): ObservabilityBrowser {
    return new ObservabilityBrowser(options);
}
