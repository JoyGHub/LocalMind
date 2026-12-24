let cachedIsMac: boolean | null = null;

function detectIsMac(): boolean {
  if (typeof navigator === 'undefined') {
    return false;
  }

  const nav = navigator as Navigator & {
    userAgentData?: { platform?: string };
  };
  const uaDataPlatform = nav.userAgentData?.platform;
  if (typeof uaDataPlatform === 'string' && uaDataPlatform.length > 0) {
    return /mac/i.test(uaDataPlatform);
  }

  const platform = typeof navigator.platform === 'string' ? navigator.platform : '';
  if (platform.length > 0) {
    return /mac|iphone|ipad|ipod/i.test(platform);
  }

  const userAgent = typeof navigator.userAgent === 'string' ? navigator.userAgent : '';
  return /mac os x|macintosh/i.test(userAgent);
}

export function initPlatformDetection(): boolean {
  if (cachedIsMac === null) {
    cachedIsMac = detectIsMac();
  }
  return cachedIsMac;
}

export function isMacOS(): boolean {
  return cachedIsMac ?? false;
}

export function resetPlatformDetectionForTests(): void {
  cachedIsMac = null;
}
