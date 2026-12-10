import assert from 'node:assert/strict';

function memoryStorage() {
    const values = new Map();

    return {
        getItem: (key) => (values.has(key) ? values.get(key) : null),
        setItem: (key, value) => {
            values.set(key, String(value));
        },
        removeItem: (key) => {
            values.delete(key);
        },
    };
}

const observers = [];

class FakePerformanceObserver {
    constructor(callback) {
        this.callback = callback;
        this.types = [];
        observers.push(this);
    }

    observe(options) {
        this.types.push(options.type);
    }

    disconnect() {}

    emit(entries) {
        this.callback({ getEntries: () => entries });
    }
}

const listeners = new Map();
const sent = [];

globalThis.PerformanceObserver = FakePerformanceObserver;
globalThis.localStorage = memoryStorage();
globalThis.sessionStorage = memoryStorage();
globalThis.performance = {
    getEntriesByType(type) {
        if (type === 'navigation') {
            return [{ responseStart: 180, type: 'navigate', requestStart: 20 }];
        }

        return [];
    },
};
globalThis.document = {
    title: 'Checkout',
    referrer: '',
    visibilityState: 'visible',
    addEventListener(name, callback) {
        listeners.set(name, callback);
    },
    removeEventListener(name) {
        listeners.delete(name);
    },
};
globalThis.window = {
    location: { href: 'https://shop.test/checkout/42', pathname: '/checkout/42' },
    innerWidth: 390,
    innerHeight: 844,
    addEventListener(name, callback) {
        listeners.set(`window:${name}`, callback);
    },
    removeEventListener(name) {
        listeners.delete(`window:${name}`);
    },
};
globalThis.history = {
    pushState() {},
};
globalThis.fetch = async (_url, init) => {
    sent.push(JSON.parse(init.body));

    return { ok: true };
};

const { createObservabilityBrowser } = await import('../dist/index.js');

const obs = createObservabilityBrowser({
    endpoint: 'https://inspector.test/api/v1/ingest',
    projectKey: 'obs_test',
    environment: 'testing',
    autoPageViews: false,
    captureJsErrors: false,
    captureWebVitals: true,
    flushIntervalMs: 60_000,
});

obs.start();
assert.equal(sent.length, 0, 'vitals wait for consent');

obs.setConsent(true);

const paint = observers.find((observer) => observer.types.includes('paint'));
const lcp = observers.find((observer) => observer.types.includes('largest-contentful-paint'));
const shift = observers.find((observer) => observer.types.includes('layout-shift'));
const event = observers.find((observer) => observer.types.includes('event'));
assert.ok(paint && lcp && shift && event);

paint.emit([{ name: 'first-contentful-paint', startTime: 900, duration: 0, entryType: 'paint' }]);
lcp.emit([{ name: 'largest-contentful-paint', startTime: 2400, duration: 0, entryType: 'largest-contentful-paint' }]);
shift.emit([
    { name: 'layout-shift', startTime: 10, duration: 0, entryType: 'layout-shift', value: 0.02, hadRecentInput: false },
    { name: 'layout-shift', startTime: 20, duration: 0, entryType: 'layout-shift', value: 0.5, hadRecentInput: true },
]);
event.emit([{ name: 'click', startTime: 30, duration: 180, entryType: 'event' }]);

document.visibilityState = 'hidden';
listeners.get('visibilitychange')();

await new Promise((resolve) => setTimeout(resolve, 0));

assert.equal(sent.length, 1);
const events = sent[0].events;
const byName = Object.fromEntries(events.map((entry) => [entry.payload.name, entry.payload]));

assert.equal(byName.TTFB.value, 180);
assert.equal(byName.TTFB.rating, 'good');
assert.equal(byName.FCP.value, 900);
assert.equal(byName.FCP.rating, 'good');
assert.equal(byName.LCP.value, 2400);
assert.equal(byName.LCP.rating, 'good');
assert.equal(byName.CLS.value, 0.02);
assert.equal(byName.CLS.rating, 'good');
assert.equal(byName.INP.value, 180);
assert.equal(byName.INP.rating, 'good');
assert.equal(byName.LCP.path, '/checkout/42');
assert.equal(byName.LCP.navigation_type, 'navigate');
assert.equal(byName.LCP.consent.analytics, true);

obs.destroy();
