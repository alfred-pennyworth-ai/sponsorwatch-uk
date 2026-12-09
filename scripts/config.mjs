export function siteURL() {
  const url = new URL(process.env.SITE_URL || "https://alfred-pennyworth-ai.github.io/sponsorwatch-uk/");
  if (!/^https?:$/.test(url.protocol) || url.search || url.hash) throw Error("Invalid SITE_URL");
  return url.href.replace(/\/?$/, "/");
}
