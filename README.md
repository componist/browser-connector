# @componist/browser-connector

Consent-aware browser SDK for [Inspector](https://github.com/componist/browser-connector). It sends page views, Core Web Vitals, JavaScript errors, and custom business events to the Inspector platform.

Nothing is sent until the visitor grants analytics consent. Storage or network failures are swallowed so the host page keeps working.

## Requirements

- A browser with `fetch`
- A project on the Inspector platform and an API key (`obs_…`)
- The ingest URL of that platform (`POST /api/v1/ingest`)

The package is ESM. Build output is `dist/` (`tsc`). Source lives in `src/index.ts`.

## Installation

```bash
npm install @componist/browser-connector
```

Without a published release, install from GitHub:

```bash
npm install github:componist/browser-connector
```

## Quick start

```ts
import { createObservabilityBrowser } from '@componist/browser-connector';

const obs = createObservabilityBrowser({
    endpoint: 'https://your-platform.example/api/v1/ingest',
    projectKey: 'obs_...',
    environment: 'production',
});

obs.start();

// Call this only after the visitor accepts analytics.
obs.setConsent(true);
```

Until `setConsent(true)`, page views, errors, and `track()` are dropped. A previous consent choice is read from `localStorage` (`obs_consent_analytics` = `1` or `0`) and restored on the next page load.

## Options

| Option | Default | Meaning |
|---|---|---|
| `endpoint` | required | `POST` URL for batches, usually `https://…/api/v1/ingest`. |
| `projectKey` | required | Bearer token. An empty key makes `flush()` a no-op. |
| `environment` | `production` | Environment name on every batch. |
| `autoPageViews` | `true` | After `start()`, record the current page and later `pushState` / `popstate` navigations. |
| `captureJsErrors` | `true` | After `start()`, listen for `window` `error` and `unhandledrejection`. |
| `captureWebVitals` | `true` | After consent, observe LCP, INP, CLS, FCP, and TTFB and send `web_vital`. |
| `flushIntervalMs` | `5000` | Interval that flushes the in-memory queue. |

`start()` is safe to call once. A second call does nothing. It does nothing at all when `window` is missing (SSR).

## Consent

```ts
obs.setConsent(true);
obs.getConsent(); // { analytics: true }
obs.setConsent(false);
```

`setConsent(false)` writes `0` to localStorage and clears the queue. Events already accepted by the platform stay there. Events still waiting are discarded and are not retried.

`identify`, `track`, `trackPageView`, and `trackJsError` all return immediately when analytics consent is off.

## What is captured

| Method | Event type | When |
|---|---|---|
| `trackPageView()` | `page_view` | `start()` with `autoPageViews`, or a manual call |
| Web Vitals observers | `web_vital` | `start()` or `setConsent(true)` when `captureWebVitals` is on |
| `error` / `unhandledrejection` | `js_error` | `start()` with `captureJsErrors` |
| `track(name, properties)` | `business` | Manual call |
| `captureReactError(error, componentStack?)` | `js_error` | From a React error boundary |

Every event includes:

- `session_id` — created in `sessionStorage` (`obs_session_id`), so it ends with the tab
- `visitor_id` — created in `localStorage` (`obs_visitor_id`)
- `user_key` — only after `identify()`, otherwise `null`
- `consent: { analytics: true }`

Page views also send `url`, `path`, `title`, `referrer`, and a device block: `user_agent`, `language`, `viewport_width`, `viewport_height`.

JavaScript errors send `message`, `filename`, `lineno`, `colno`, and `stack`. Promise rejections use the error message, the string reason, or `"Unhandled promise rejection"`. `captureReactError` joins `error.stack` and the React component stack.

`track('checkout.completed', { order_id: 15 })` sends type `business` with `name` and `properties`.

Web Vitals use the same analytics consent as page views. Nothing is queued until `setConsent(true)` (or a stored consent of `1`). The SDK then observes:

| Name | When it is sent | Rating thresholds (good / needs-improvement / poor) |
|---|---|---|
| `TTFB` | Navigation timing, once | 800 ms / 1800 ms |
| `FCP` | First paint entry, once | 1800 ms / 3000 ms |
| `LCP` | When the page is hidden | 2500 ms / 4000 ms |
| `CLS` | When the page is hidden (shifts with recent input are ignored) | 0.1 / 0.25 |
| `INP` | Longest interaction when the page is hidden | 200 ms / 500 ms |

Each event includes `name`, `value`, `rating` (`good`, `needs-improvement`, `poor`), `path`, and `navigation_type`. `CLS` keeps a decimal value. The other metrics are milliseconds. Set `captureWebVitals: false` to disable this.

Pass `traceId` on `trackPageView`, `trackJsError`, or `track` when the page should line up with a server trace from the Laravel SDK.

## Identify

```ts
await obs.identify('user-42');
```

The raw id is not stored and not sent. The SDK writes `sha256(externalUserId)` to `localStorage` (`obs_user_key`) and attaches that hash as `user_key` on later events. Without `crypto.subtle` it falls back to a short `legacy_` prefix plus base64. `identify` does nothing when consent is off or the id is empty.

## Inertia and React

```ts
obs.installInertiaHooks(router);
```

`router` is optional. When it has `on`, the SDK listens for Inertia `navigate` and records a page view with the page URL. It also listens for the `inertia:navigate` window event.

From a React error boundary:

```tsx
componentDidCatch(error: Error, info: { componentStack?: string }) {
    obs.captureReactError(error, info.componentStack);
}
```

`captureReactError` still respects consent: without analytics consent the error is not queued.

## Transport

Events sit in an in-memory queue. A flush runs when:

- the interval elapses (`flushIntervalMs`, default 5 seconds), or
- the queue reaches 20 events.

`flush()` is a no-op without consent, without a project key, or when the queue is empty. The request is `fetch` with `keepalive: true`:

```json
{
  "schema_version": "1",
  "environment": "production",
  "sdk": {
    "name": "browser-connector",
    "version": "0.1.0"
  },
  "sent_at": "2026-12-06T10:00:00.000Z",
  "idempotency_key": "…",
  "events": []
}
```

Auth is `Authorization: Bearer {projectKey}`. A failed `fetch` puts the batch back at the front of the queue. There is no separate retry loop beyond the next interval. HTTP error statuses are not checked; a completed `fetch` drops the batch.

Call `destroy()` to clear the flush timer (tests, hot reload, leaving a SPA shell).

## Failure behavior

Monitoring must not break the page.

- `localStorage` / `sessionStorage` failures are ignored. Ids then exist only for that call.
- A failed send restores the queue and does not throw.
- `setConsent`, `start`, and the public track methods do not throw on storage or network problems.

## License

MIT.
