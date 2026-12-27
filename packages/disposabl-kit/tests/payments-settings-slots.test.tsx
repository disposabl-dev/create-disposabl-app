import { describe, expect, mock, test } from "bun:test";
import { join, resolve } from "node:path";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { AccountApi } from "../client/auth/client";
import type { FeedbackApi } from "../client/feedback/index";
import * as oneShim from "../client/one-mcp-shim.web";
import type { PaymentsSession } from "../client/payments/index";
import { definePaymentsCatalog } from "../payments";

let hapticSelections = 0;

mock.module("one", () => ({
  ...oneShim,
  One: {
    ...oneShim.One,
    AppInfo: { version: "1.2.3", build: "42", name: "Starter" },
    Haptics: {
      selection: () => {
        hapticSelections += 1;
      },
      impact: () => {},
      notification: () => {},
      performAndroidHaptics: () => {},
    },
  },
}));
mock.module("one/ui", () => oneShim);

const { PaymentsPanel, formatProductPrice, resolveFeaturedPlanId } =
  await import("../client/payments/ui/PaymentsPanel");
const {
  ProfileCard,
  SettingsRow,
  SettingsSection,
  SettingsSheet,
  SettingsSheetFrame,
  resolveProfileLabel,
} = await import("../client/settings/SettingsSheet");

const KIT_DIR = resolve(import.meta.dir, "..");
const APP_DIR = resolve(KIT_DIR, "../../apps/app");

const catalog = definePaymentsCatalog({
  creditFeature: "app_credits",
  plans: [
    {
      id: "lite_monthly",
      kind: "subscription",
      name: "Lite",
      tagline: "750 credits every month",
      dollars: 5,
      credits: 750,
    },
    {
      id: "pro_monthly",
      kind: "subscription",
      name: "Pro",
      tagline: "10,000 credits every month",
      dollars: 49,
      credits: 10_000,
    },
  ],
  topups: [
    {
      id: "pack_500",
      kind: "topup",
      name: "Credit Pack",
      tagline: "500 non-expiring credits",
      dollars: 5,
      credits: 500,
    },
  ],
});

function makeSession(overrides: Partial<PaymentsSession> = {}): PaymentsSession {
  return {
    status: { credits: 250, plan: null, source: null, apple: false, google: false },
    offers: undefined,
    offersLoading: false,
    offersFailed: false,
    busy: false,
    pendingProductId: null,
    platformMode: "web",
    notice: "",
    failed: false,
    storeEnabled: false,
    refresh: async () => undefined,
    reloadOffers: async () => ({}),
    buy: async () => {},
    restore: async () => {},
    manage: async () => {},
    clearNotice: () => {},
    ...overrides,
  };
}

const dummyApi = {} as unknown as AccountApi;
const dummyFeedback = {} as unknown as FeedbackApi;

describe("PaymentsPanel & SettingsSheet opt-in slots", () => {
  test("subpath exports resolve client/payments/ui and client/settings", () => {
    expect(Bun.resolveSync("@disposabl/kit/client/payments/ui", APP_DIR)).toBe(
      join(KIT_DIR, "client/payments/ui/PaymentsPanel.tsx"),
    );
    expect(Bun.resolveSync("@disposabl/kit/client/settings", APP_DIR)).toBe(
      join(KIT_DIR, "client/settings/SettingsSheet.tsx"),
    );
  });

  test("PaymentsPanel preserves starter defaults and supports opt-in slots", () => {
    expect(formatProductPrice(catalog.plans[0]!, false, undefined)).toBe("$5/mo");
    expect(formatProductPrice(catalog.plans[0]!, true, { lite_monthly: { price: "€5.99" } })).toBe(
      "€5.99/mo",
    );
    expect(formatProductPrice(catalog.topups[0]!, false, undefined)).toBe("$5");
    expect(resolveFeaturedPlanId(catalog.plans)).toBe("pro_monthly");
    expect(resolveFeaturedPlanId(catalog.plans, "lite_monthly")).toBe("lite_monthly");

    const starterHtml = renderToStaticMarkup(
      <PaymentsPanel catalog={catalog} session={makeSession()} />,
    );
    expect(starterHtml).toContain("Free");
    expect(starterHtml).toContain("250 credits");
    expect(starterHtml).toContain("Choose Lite");
    expect(starterHtml).toContain("Choose Pro");
    expect(starterHtml).toContain("Buy · $5");
    expect(starterHtml).not.toContain('aria-expanded="');

    const collapsedHtml = renderToStaticMarkup(
      <PaymentsPanel
        catalog={catalog}
        session={makeSession({
          status: {
            credits: 1250,
            plan: "lite_monthly",
            source: "web",
            apple: false,
            google: false,
          },
        })}
        embedded
        compact
        defaultExpanded={false}
        className="custom-payments-panel"
        headerIcon={<span data-testid="hdr-icon">★</span>}
        balanceLabel="Credits"
        balanceFormatter={(n) => <span data-testid="rolling">{n} cr</span>}
        afterBalanceSlot={<section data-testid="breakdown">Recent usage</section>}
        footerSlot={<div data-testid="footer">Custom footer</div>}
      />,
    );
    expect(collapsedHtml).toContain("custom-payments-panel");
    expect(collapsedHtml).toContain('data-testid="hdr-icon"');
    expect(collapsedHtml).toContain("Credits");
    expect(collapsedHtml).toContain("Lite");
    expect(collapsedHtml).toContain('data-testid="rolling">1250 cr</span>');
    expect(collapsedHtml).toContain('aria-expanded="false"');
    expect(collapsedHtml).toContain("Plans");
    expect(collapsedHtml).toContain("Manage");
    expect(collapsedHtml).toContain('data-testid="breakdown"');
    expect(collapsedHtml).toContain('data-testid="footer"');
    expect(collapsedHtml).not.toContain("Switch to Pro");

    const expandedCustomHtml = renderToStaticMarkup(
      <PaymentsPanel
        catalog={catalog}
        session={makeSession()}
        embedded
        defaultExpanded
        collapsible
        planIcon={<span data-testid="plan-icon">◆</span>}
        featuredBadge={<span data-testid="featured-badge">Popular</span>}
        brandButtonClassName="bg-brand-custom"
        afterBalanceSlot={<section data-testid="breakdown">Recent usage</section>}
      />,
    );
    expect(expandedCustomHtml).toContain('aria-expanded="true"');
    expect(expandedCustomHtml).toContain("Hide");
    expect(expandedCustomHtml).toContain('data-testid="plan-icon"');
    expect(expandedCustomHtml).toContain('data-testid="featured-badge">Popular</span>');
    expect(expandedCustomHtml).toContain("bg-brand-custom");
    expect(expandedCustomHtml).toContain("Choose Pro");

    const nativeStoreHtml = renderToStaticMarkup(
      <PaymentsPanel
        catalog={catalog}
        session={makeSession({
          platformMode: "apple",
          storeEnabled: true,
          offers: {
            lite_monthly: { price: "$4.99" },
            pro_monthly: { price: "$49.99" },
            pack_500: { price: "$4.99" },
          },
        })}
        site="https://example.com"
      />,
    );
    expect(nativeStoreHtml).toContain("$4.99/mo");
    expect(nativeStoreHtml).toContain("Restore purchases");
    expect(nativeStoreHtml).toContain("Terms of Use");
  });

  test("SettingsSheet preserves starter defaults and renders opt-in slots and primitives", () => {
    expect(resolveProfileLabel({ signedIn: false })).toEqual({
      title: "Sign in or create account",
      subtitle: "Sync your data across devices",
      initials: "?",
      isMasked: false,
    });
    expect(
      resolveProfileLabel({ signedIn: true, label: "alice@example.com", masked: true }),
    ).toEqual({
      title: "a••••@example.com",
      subtitle: "Manage your account",
      initials: "•",
      isMasked: true,
    });
    expect(
      resolveProfileLabel({
        signedIn: true,
        label: "alice@example.com",
        displayLabel: "Alice",
        masked: true,
      }),
    ).toEqual({
      title: "Alice",
      subtitle: "Manage your account",
      initials: "AL",
      isMasked: false,
    });

    const starterHtml = renderToStaticMarkup(
      <SettingsSheet
        open
        onOpenChange={() => {}}
        api={dummyApi}
        accountLabel="alice@example.com"
        feedback={dummyFeedback}
        site="https://example.com"
        signedIn={false}
        onOpenLogin={() => {}}
      />,
    );
    expect(starterHtml).toContain("Settings");
    expect(starterHtml).toContain('aria-label="Close"');
    expect(starterHtml).toContain("Sign in or create account");
    expect(starterHtml).toContain("Appearance");
    expect(starterHtml).toContain("Report bug or feedback");
    expect(starterHtml).toContain("Privacy Policy");
    expect(starterHtml).toContain("Terms of Use");
    expect(starterHtml).toContain("v1.2.3 (42)");

    const slottedHtml = renderToStaticMarkup(
      <SettingsSheet
        open
        onOpenChange={() => {}}
        api={dummyApi}
        accountLabel="alice@example.com"
        accountDisplayLabel="Alice W."
        site="https://example.com"
        signedIn={false}
        onOpenLogin={() => {}}
        closeButton={<button data-testid="custom-close">Done</button>}
        headerRight={<span data-testid="hdr-right">Beta</span>}
        beforeAccountSlot={<div data-testid="before-acct">Notice</div>}
        plansSection={
          <SettingsSection title="Billing" divided>
            <SettingsRow label="Plans & credits" trailing="Pro" chevron onClick={() => {}} />
          </SettingsSection>
        }
        extraSections={
          <SettingsSection>
            <SettingsRow label="Workspace" subtitle="Default project" />
          </SettingsSection>
        }
        appearanceRows={<SettingsRow label="Haptic feedback" trailing={<span>On</span>} />}
        feedbackSlot={<SettingsRow label="Send feedback" chevron onClick={() => {}} />}
        footerSlot={<div data-testid="sheet-footer">Footer</div>}
      />,
    );
    expect(slottedHtml).toContain('data-testid="custom-close"');
    expect(slottedHtml).toContain('data-testid="hdr-right"');
    expect(slottedHtml).toContain('data-testid="before-acct"');
    expect(slottedHtml).toContain("Alice W.");
    expect(slottedHtml).toContain("Billing");
    expect(slottedHtml).toContain("Plans &amp; credits");
    expect(slottedHtml).toContain("Workspace");
    expect(slottedHtml).toContain("Default project");
    expect(slottedHtml).toContain("Haptic feedback");
    expect(slottedHtml).toContain("Send feedback");
    expect(slottedHtml).not.toContain("Report bug or feedback");
    expect(slottedHtml).toContain('data-testid="sheet-footer"');

    const replacedAppearanceHtml = renderToStaticMarkup(
      <SettingsSheet
        open
        onOpenChange={() => {}}
        appearanceSection={<div data-testid="custom-appearance">Theme picker</div>}
      />,
    );
    expect(replacedAppearanceHtml).toContain('data-testid="custom-appearance"');
    expect(replacedAppearanceHtml).not.toContain("Appearance, System");

    const maskedProfileHtml = renderToStaticMarkup(
      <ProfileCard label="alice@example.com" signedIn maskIdentity onOpen={() => {}} />,
    );
    expect(maskedProfileHtml).toContain("a••••@example.com");
    expect(maskedProfileHtml).toContain('aria-label="Reveal account"');

    const frameHtml = renderToStaticMarkup(
      <SettingsSheetFrame open onOpenChange={() => {}} title="Plans">
        <div>Body</div>
      </SettingsSheetFrame>,
    );
    expect(frameHtml).toContain("Plans");
    expect(frameHtml).toContain("Body");

    const dividedHtml = renderToStaticMarkup(
      <SettingsSection divided>
        <SettingsRow label="First" />
        {null}
        <SettingsRow label="Second" />
      </SettingsSection>,
    );
    expect(dividedHtml.match(/role="none"/g)?.length).toBe(1);
    expect(
      renderToStaticMarkup(
        <SettingsSection divided>
          <SettingsRow label="Only" />
          {false}
        </SettingsSection>,
      ),
    ).not.toContain('role="none"');
  });

  test("SettingsRow dispatches onRowHaptic override or native selection haptic", () => {
    hapticSelections = 0;
    let clicks = 0;
    let customHaptics = 0;

    const nativeEl = SettingsRow({
      label: "Native haptic",
      hapticsEnabled: true,
      onClick: () => {
        clicks += 1;
      },
    }) as ReactElement<{ onClick: () => void }>;
    nativeEl.props.onClick();
    expect(clicks).toBe(1);
    expect(hapticSelections).toBe(1);

    const customEl = SettingsRow({
      label: "Custom haptic",
      hapticsEnabled: true,
      onHaptic: () => {
        customHaptics += 1;
      },
      onClick: () => {
        clicks += 1;
      },
    }) as ReactElement<{ onClick: () => void }>;
    customEl.props.onClick();
    expect(clicks).toBe(2);
    expect(customHaptics).toBe(1);
    expect(hapticSelections).toBe(1);
  });
});
