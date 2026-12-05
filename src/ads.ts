type OjtAdsNative = {
  isAdFree(): boolean;
  minutesLeft(): number;
  isReady(): boolean;
  showRewarded(): void;
};

declare global {
  interface Window {
    OjtAds?: OjtAdsNative;
    onOjtAdResult?: (result: string) => void;
  }
}

export const adsAvailable = () => !!window.OjtAds;
export const isAdFree = () => window.OjtAds?.isAdFree() ?? false;
export const adFreeMinutesLeft = () => window.OjtAds?.minutesLeft() ?? 0;
export const showFreeHourAd = () => window.OjtAds?.showRewarded();
