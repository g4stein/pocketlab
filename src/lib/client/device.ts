/**
 * Browser-side device detection for tester submissions.
 *
 * PocketLab sells real-phone runs, so a desktop or laptop browser must never be
 * recorded as "android". `isPhone` is true only for an Android phone or an
 * iPhone/iPod. Tablets and desktops (including iPadOS, which reports
 * "Macintosh") are not phones.
 *
 * Chrome on Android reduces its user agent ("Android 10; K"), so the real model
 * and OS version come from User-Agent Client Hints when the browser has them.
 */

export interface DetectedDevice {
  isPhone: boolean;
  platform: "ios" | "android" | null;
  model?: string;
  osVersion?: string;
  browser?: string;
  /** Human-readable, e.g. "Pixel 8 · Android 14 · Chrome 131" or "Desktop · Windows · Chrome 131". */
  label: string;
}

interface UAData {
  mobile?: boolean;
  platform?: string;
  brands?: { brand: string; version: string }[];
  getHighEntropyValues?: (hints: string[]) => Promise<{ model?: string; platformVersion?: string }>;
}

function browserOf(ua: string, uad?: UAData): string | undefined {
  const brand = uad?.brands?.find((b) => !/not.?a.?brand|chromium/i.test(b.brand));
  if (brand) return `${brand.brand.replace("Google ", "")} ${brand.version}`;
  const rules: [RegExp, string][] = [
    [/SamsungBrowser\/(\d+)/, "Samsung Internet"],
    [/EdgA?\/(\d+)/, "Edge"],
    [/(?:Firefox|FxiOS)\/(\d+)/, "Firefox"],
    [/CriOS\/(\d+)/, "Chrome"],
    [/Chrome\/(\d+)/, "Chrome"],
    [/Version\/(\d+)[\d.]*.*Safari/, "Safari"],
  ];
  for (const [re, name] of rules) {
    const m = ua.match(re);
    if (m) return `${name} ${m[1]}`;
  }
  return undefined;
}

function desktopOs(ua: string, uad?: UAData): string {
  if (uad?.platform) return uad.platform;
  if (/Windows/.test(ua)) return "Windows";
  if (/Macintosh|Mac OS X/.test(ua)) return "macOS";
  if (/CrOS/.test(ua)) return "ChromeOS";
  if (/Linux/.test(ua)) return "Linux";
  return "desktop";
}

export async function detectDevice(): Promise<DetectedDevice> {
  if (typeof navigator === "undefined") return { isPhone: false, platform: null, label: "Unknown device" };
  const ua = navigator.userAgent;
  const uad = (navigator as Navigator & { userAgentData?: UAData }).userAgentData;
  const browser = browserOf(ua, uad);
  const touch = (navigator.maxTouchPoints ?? 0) > 1;

  const isIPhone = /iPhone|iPod/.test(ua);
  const isIPad = /iPad/.test(ua) || (/Macintosh/.test(ua) && touch);
  const isAndroid = /Android/.test(ua) || uad?.platform === "Android";

  if (isIPhone || isIPad) {
    const osVersion = ua.match(/OS (\d+[_\d]*)/)?.[1]?.replace(/_/g, ".");
    const model = isIPhone ? "iPhone" : "iPad";
    return {
      isPhone: isIPhone,
      platform: "ios",
      model,
      osVersion: osVersion ? `iOS ${osVersion}` : undefined,
      browser,
      label: [model, osVersion ? `iOS ${osVersion}` : "iOS", browser].filter(Boolean).join(" · "),
    };
  }

  if (isAndroid) {
    const mobile = uad?.mobile ?? /Mobile/.test(ua);
    // "Android 14; SM-S918B)" carries the model; Chrome's reduced UA says "K" instead.
    const uaModel = ua.match(/Android [\d.]+; ([^;)]+)\)/)?.[1]?.trim();
    let model: string | undefined = uaModel && uaModel !== "K" && !/^wv$/i.test(uaModel) ? uaModel.slice(0, 60) : undefined;
    let version = ua.match(/Android (\d+(?:\.\d+)?)/)?.[1];
    try {
      const hi = await uad?.getHighEntropyValues?.(["model", "platformVersion"]);
      if (hi?.model) model = hi.model;
      if (hi?.platformVersion) version = hi.platformVersion.split(".")[0];
    } catch {
      // Client hints are optional; keep the user-agent values.
    }
    const osVersion = version ? `Android ${version}` : "Android";
    return {
      isPhone: mobile,
      platform: "android",
      model: model || (mobile ? "Android phone" : "Android tablet"),
      osVersion,
      browser,
      label: [model || (mobile ? "Android phone" : "Android tablet"), osVersion, browser].filter(Boolean).join(" · "),
    };
  }

  return { isPhone: false, platform: null, browser, label: ["Desktop", desktopOs(ua, uad), browser].filter(Boolean).join(" · ") };
}
