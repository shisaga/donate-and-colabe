export function profileLink(item) {
  const social = !item.network || item.network === 'instagram';
  const href = social && (!item.website || /^@?[a-zA-Z0-9._]+$/.test(item.website)) && item.handle
    ? 'https://instagram.com/' + item.handle : item.website;
  if (!href) return null;
  try {
    const url = new URL(/^https?:\/\//i.test(href) ? href : 'https://' + href);
    if (url.username || url.password) return null;
    return url.href;
  } catch { return null; }
}
