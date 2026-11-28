// Birçok sunucu videoyu yalnızca kendi sayfasından gelen isteğe verir.
// Eklentinin kendi isteklerine sayfanın Referer/Origin bilgisini bu kurallarla ekliyoruz.

export function newRuleId() {
  return 1 + Math.floor(Math.random() * 2_000_000_000);
}

export function hostsOf(urls) {
  const hosts = new Set();
  for (const u of urls) {
    try {
      const h = new URL(u).hostname;
      if (h) hosts.add(h);
    } catch {
      // geçersiz adresleri atla
    }
  }
  return [...hosts];
}

export function isWebUrl(url) {
  return /^https?:\/\//i.test(url || '');
}

/**
 * forFetch: eklentinin kendi fetch() istekleri için (Origin de eklenir).
 * Aksi halde chrome.downloads ile başlatılan indirme içindir.
 */
export async function setHeaderRule(ruleId, { referer, urlFilter, requestDomains, forFetch = false }) {
  const requestHeaders = [{ header: 'referer', operation: 'set', value: referer }];
  const condition = {};
  if (urlFilter) condition.urlFilter = urlFilter;
  if (requestDomains?.length) condition.requestDomains = requestDomains;
  if (forFetch) {
    requestHeaders.push({ header: 'origin', operation: 'set', value: new URL(referer).origin });
    condition.initiatorDomains = [chrome.runtime.id];
    condition.resourceTypes = ['xmlhttprequest'];
  }
  await chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [ruleId],
    addRules: [
      {
        id: ruleId,
        priority: 1,
        action: { type: 'modifyHeaders', requestHeaders },
        condition,
      },
    ],
  });
}

export async function removeRule(ruleId) {
  await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [ruleId] });
}
