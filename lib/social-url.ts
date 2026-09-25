export function isSocialPostUrl(url: string): boolean {
  return (
    /instagram\.com\/(p|reel|tv)\//i.test(url) ||
    /facebook\.com\/.+(posts|photos|share|watch|reel|videos)\//i.test(url) ||
    /facebook\.com\/permalink\.php/i.test(url) ||
    /fb\.watch\//i.test(url) ||
    /x\.com\/.+\/status\//i.test(url) ||
    /twitter\.com\/.+\/status\//i.test(url)
  );
}

export function isSocialProfileUrl(url: string): boolean {
  if (isSocialPostUrl(url)) return false;
  return (
    /instagram\.com\/[^/?#]+\/?(\?.*)?$/i.test(url) ||
    /facebook\.com\/[^/?#]+\/?(\?.*)?$/i.test(url) ||
    /(?:x|twitter)\.com\/[^/?#]+\/?(\?.*)?$/i.test(url)
  );
}

export function socialPlatformOf(url: string): "instagram" | "facebook" | "x" | "web" {
  if (/instagram\.com/i.test(url)) return "instagram";
  if (/facebook\.com|fb\.watch/i.test(url)) return "facebook";
  if (/(?:x|twitter)\.com/i.test(url)) return "x";
  return "web";
}
