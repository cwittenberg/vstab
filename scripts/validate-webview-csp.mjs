import { createHash } from 'node:crypto';

// Check the first-party bootstrap before compilation and after resource copying.
// Keep the policy strict: editing its inline script requires a matching hash.
export function validateWebviewCsp(html, label = 'webview bootstrap') {
  const meta = [...html.matchAll(/<meta\b[^>]*>/gi)]
    .find(([tag]) => /http-equiv\s*=\s*["']Content-Security-Policy["']/i.test(tag))?.[0];
  const policy = meta?.match(/\bcontent\s*=\s*"([^"]*)"/i)?.[1];
  const scriptPolicy = policy?.split(';').find(value => /^\s*script-src\s/.test(value));
  if (!scriptPolicy) throw new Error(`${label}: missing script-src policy`);
  let checked = 0;
  for (const [, attributes, body] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    if (/\bsrc\s*=/i.test(attributes) || !body.trim()) continue;
    const expected = `'sha256-${createHash('sha256').update(body).digest('base64')}'`;
    if (!scriptPolicy.split(/\s+/).includes(expected))
      throw new Error(`${label}: inline script is blocked by CSP; expected ${expected}`);
    checked++;
  }
  if (!checked) throw new Error(`${label}: no inline bootstrap script found`);
  return checked;
}
