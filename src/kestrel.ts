// Kestrel demo workspace: a fictional 80-person payments startup. Every name here is invented.
// Issues are identified by summary, not key: Jira assigns keys and we take what we get.
// One definition, two consumers: the in-memory fake Workspace (tests) and the admin-page loader (real site).

export type DemoPage = { title: string; labels: string[]; body: string[] };
export type DemoIssue = { project: string; type: string; summary: string; description: string; status: string };
// lead: a display name. The loader makes that account the component lead when the site has it, so the
// owner is someone other than whoever loads the demo (and writes KMOB-1). Otherwise Jira falls back to
// the project lead, who is the loader and so counts as involved.
export type DemoComponent = { project: string; name: string; description: string; lead: string };

const adr = (decision: string, rationale: string, owner: string, date: string, extra: string[] = []) => [
  `Status: Accepted. Owner: ${owner}. Decided: ${date}.`,
  `Decision: ${decision}`,
  `Rationale: ${rationale}`,
  ...extra,
];

export const kestrel = {
  space: { key: 'KDEC', name: 'Decisions' },
  pages: [
    {
      title: 'ADR-001: Postgres is the system of record for the ledger',
      labels: ['decision'],
      body: adr(
        'All ledger entries live in a single Postgres cluster; no secondary write stores.',
        'Double-entry integrity needs serialisable transactions; we rejected DynamoDB for that reason.',
        'Tomasz Wierzbicki (Ledger)',
        '9 Sep 2025',
      ),
    },
    {
      title: 'ADR-002: Idempotency keys on every payment write API',
      labels: ['decision'],
      body: adr(
        'Every POST/PUT on payment endpoints must accept and enforce an Idempotency-Key header.',
        'Mobile retries on flaky networks caused 31 duplicate charges in Q2 2025.',
        'Dana Okafor (Payments Core)',
        '2 Oct 2025',
      ),
    },
    {
      title: 'ADR-003: Native mobile apps (Swift and Kotlin), no cross-platform framework',
      labels: ['decision'],
      body: adr(
        'iOS and Android apps stay fully native.',
        'Card-scanning and secure-enclave key storage needed platform APIs our React Native spike could not reach cleanly.',
        'Leo Marchetti (Mobile)',
        '20 Oct 2025',
      ),
    },
    {
      title: 'ADR-004: Field-level encryption for all PII via KMS',
      labels: ['decision'],
      body: adr(
        'PII columns are encrypted per field with KMS-managed keys, not only at the disk level.',
        'Required for our PCI DSS scope reduction and the bank partner audit.',
        'Amara Nwosu (Security)',
        '14 Nov 2025',
      ),
    },
    {
      title: 'ADR-005: Feature flags expire after 30 days',
      labels: ['decision'],
      body: adr(
        'Every feature flag has an owner and is removed or made permanent within 30 days.',
        'Stale flags caused the November 2025 refund-path bug.',
        'Kuldeep Takhi (Platform)',
        '8 Dec 2025',
      ),
    },
    {
      title: 'ADR-006: Single region (eu-west) until 2027',
      labels: ['decision'],
      body: adr(
        'All customer data and compute stay in eu-west until the 2027 data-residency review.',
        'Our EU banking licence terms; multi-region adds cost we cannot justify at 80 people.',
        'Tomasz Wierzbicki (Ledger)',
        '15 Jan 2026',
      ),
    },
    {
      title: 'ADR-007: Mobile stays on REST + BFF; GraphQL gateway rejected',
      labels: ['decision'],
      body: adr(
        'Mobile clients keep talking REST through the mobile backend-for-frontend (BFF). We will not introduce a GraphQL gateway for mobile.',
        'CDN caching of BFF responses cut mobile p95 latency by 40%. GraphQL POST queries are not CDN-cacheable without persisted queries, so a gateway would throw that win away. GraphQL was rejected for that reason.',
        'Kuldeep Takhi (Platform)',
        '14 Mar 2026',
        ['Revisit if: persisted queries become standard in our client stack.'],
      ),
    },
    {
      title: 'ADR-008: Webhooks are delivered at least once, signed with HMAC',
      labels: ['decision'],
      body: adr(
        'Merchant webhooks are at-least-once and HMAC-SHA256 signed; merchants dedupe by event id.',
        'Exactly-once delivery was not achievable across merchant outages.',
        'Dana Okafor (Payments Core)',
        '3 Apr 2026',
      ),
    },
    {
      // Deliberately NOT labelled: a decision buried in meeting notes, for the Suspected tier. It clashes
      // with KMOB-1 on the checkout flow, a point ADR-007 doesn't cover, and Leo (KMOB-1's author) was there.
      // No owner or reason is stated, and no KMOB-2 search word (endpoint, partner...) appears.
      title: 'Platform sync notes: 2 Feb 2026',
      labels: [],
      body: [
        'Attendees: Kuldeep Takhi, Sam Whitfield, Leo Marchetti.',
        'Decided: the mobile checkout path is frozen until the v1 API retires at the end of Q3 2026. No team changes how the mobile apps reach checkout-service before then, so no new gateway, proxy or routing goes in front of it.',
        'Action: Sam to publish the v1 sunset timeline.',
      ],
    },
    {
      title: 'INC-42 Postmortem: checkout outage after API gateway change',
      labels: ['postmortem'],
      body: [
        'Date: 27 Jan 2026. Severity: SEV-1. Duration: 47 minutes. Incident commander: Dana Okafor.',
        'What happened: a gateway routing change bypassed the BFF response cache. Cache misses sent the full mobile load to checkout-service, which ran out of DB connections. Checkout was down for 47 minutes.',
        'Recommendation: load-test the cache layer first before any change to the API gateway or mobile routing.',
      ],
    },
  ] satisfies DemoPage[],
  projects: [
    { key: 'KMOB', name: 'Kestrel Mobile' },
    { key: 'KAPI', name: 'Kestrel API Platform' },
  ],
  components: [
    {
      project: 'KAPI',
      name: 'checkout-service',
      description: 'Owner: Kuldeep Takhi, Platform team. Handles card authorisation and order capture for web and mobile.',
      lead: 'Kuldeep Takhi',
    },
  ] satisfies DemoComponent[],
  issues: [
    {
      project: 'KMOB',
      type: 'Epic',
      summary: 'Replace mobile REST API with a GraphQL gateway',
      description:
        'Mobile screens over-fetch and make 6-9 REST calls each. Put a GraphQL gateway in front of our services so the apps fetch exactly what each screen needs in one round trip. Covers payload size, caching and the checkout flow (which calls checkout-service). Author: Leo Marchetti (Mobile).',
      status: 'To Do',
    },
    {
      project: 'KAPI',
      type: 'Epic',
      summary: 'Mobile payload optimisation',
      description:
        'Trim BFF response payloads for the top 10 mobile screens: sparse fieldsets, gzip/brotli, and longer CDN TTLs on read endpoints. Stays on REST + BFF: no new gateway or query language, and the checkout flow is out of scope. Owner: Sam Whitfield (API Platform).',
      status: 'In Progress',
    },
    {
      // Grilled after the ADR-007 override: it should hit the new Decision Record, not ADR-007.
      project: 'KMOB',
      type: 'Epic',
      summary: 'Expose a GraphQL endpoint for partner integrations',
      description:
        'Partners want one flexible API instead of a dozen REST endpoints. Expose a public GraphQL endpoint where partner servers POST arbitrary queries against orders, refunds and payouts, written however they like. Author: Sam Whitfield (API Platform).',
      status: 'To Do',
    },
  ] satisfies DemoIssue[],
};

export type Demo = typeof kestrel;

// The invented people: page owners ("Owner: Kuldeep Takhi (Platform).") and component leads. Only these
// fall back to whoever loaded the demo when the site has no such account; a real owner is never replaced.
export const demoPeople = new Set([
  ...kestrel.pages.flatMap((p) => p.body.join('\n').match(/Owner: ([^(.]+)/)?.[1].trim() ?? []),
  ...kestrel.components.map((c) => c.lead),
]);
