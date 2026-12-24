import { afterEach, describe, expect, it } from '@jest/globals';
import { initPlatformDetection, isMacOS, resetPlatformDetectionForTests } from './platform';

describe('platform detection', () => {
  const originalPlatformDescriptor = Object.getOwnPropertyDescriptor(navigator, 'platform');
  const originalUserAgentDataDescriptor = Object.getOwnPropertyDescriptor(navigator, 'userAgentData');
  const originalUserAgentDescriptor = Object.getOwnPropertyDescriptor(navigator, 'userAgent');

  const setNavigatorProp = (key: string, value: unknown) => {
    Object.defineProperty(navigator, key, {
      configurable: true,
      value,
    });
  };

  afterEach(() => {
    resetPlatformDetectionForTests();
    if (originalPlatformDescriptor) {
      Object.defineProperty(navigator, 'platform', originalPlatformDescriptor);
    } else {
      delete (navigator as any).platform;
    }
    if (originalUserAgentDataDescriptor) {
      Object.defineProperty(navigator, 'userAgentData', originalUserAgentDataDescriptor);
    } else {
      delete (navigator as any).userAgentData;
    }
    if (originalUserAgentDescriptor) {
      Object.defineProperty(navigator, 'userAgent', originalUserAgentDescriptor);
    } else {
      delete (navigator as any).userAgent;
    }
  });

  it('detects macOS via userAgentData.platform and caches the result', () => {
    setNavigatorProp('userAgentData', { platform: 'macOS' });
    setNavigatorProp('platform', 'Win32');

    expect(initPlatformDetection()).toBe(true);
    expect(isMacOS()).toBe(true);

    // Changing navigator later must not re-detect once initialized.
    setNavigatorProp('userAgentData', { platform: 'Windows' });
    expect(initPlatformDetection()).toBe(true);
    expect(isMacOS()).toBe(true);
  });

  it('falls back to navigator.platform when userAgentData is unavailable', () => {
    setNavigatorProp('userAgentData', undefined);
    setNavigatorProp('platform', 'Win32');

    expect(initPlatformDetection()).toBe(false);
    expect(isMacOS()).toBe(false);
  });

  it('defaults to false before initPlatformDetection is called', () => {
    expect(isMacOS()).toBe(false);
  });
});
