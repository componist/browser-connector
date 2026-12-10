export type ConsentState = {
    analytics: boolean;
};
export type ObservabilityBrowserOptions = {
    endpoint: string;
    projectKey: string;
    environment?: string;
    autoPageViews?: boolean;
    captureJsErrors?: boolean;
    captureWebVitals?: boolean;
    flushIntervalMs?: number;
};
export declare class ObservabilityBrowser {
    private readonly endpoint;
    private readonly projectKey;
    private readonly environment;
    private readonly autoPageViews;
    private readonly captureJsErrors;
    private readonly captureWebVitals;
    private readonly queue;
    private consent;
    private flushTimer;
    private started;
    private webVitalsStarted;
    private vitalObservers;
    private reportedVitals;
    private clsValue;
    private inpValue;
    private lcpValue;
    private onVisibilityChange;
    constructor(options: ObservabilityBrowserOptions);
    start(): this;
    getConsent(): ConsentState;
    setConsent(analytics: boolean): void;
    identify(externalUserId: string): Promise<void>;
    trackPageView(overrides?: Partial<{
        url: string;
        path: string;
        title: string;
        referrer: string;
        traceId: string;
    }>): void;
    trackJsError(error: {
        message: string;
        filename?: string;
        lineno?: number;
        colno?: number;
        stack?: string;
        traceId?: string;
    }): void;
    track(name: string, properties?: Record<string, unknown>, traceId?: string): void;
    /**
     * Hook Inertia navigations and optional React error boundary helpers for monitored apps.
     */
    installInertiaHooks(router?: {
        on: (event: string, callback: (event: {
            detail?: {
                page?: {
                    url?: string;
                };
            };
        }) => void) => void;
    }): this;
    captureReactError(error: Error, componentStack?: string): void;
    flush(): Promise<void>;
    destroy(): void;
    private maybeCaptureWebVitals;
    private stopWebVitals;
    private observeVital;
    private captureNavigationTiming;
    private flushPendingVitals;
    private emitVital;
    private navigationType;
    private enqueue;
    private identityPayload;
    private devicePayload;
}
export declare function createObservabilityBrowser(options: ObservabilityBrowserOptions): ObservabilityBrowser;
