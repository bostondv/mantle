// The sign-in email: text first, a simple HTML twin, no tracking pixels and no wrapped links. The code and the one-tap
// link are the only things in it that matter, and both are short-lived.
export interface RenderedMail {
  subject: string;
  text: string;
  html: string;
}

const esc = (s: string): string => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);

/** The email that carries the six-digit code and the one-tap link. `minutes` is how long both work. */
export function signInEmail({ code, link, minutes }: { code: string; link: string; minutes: number }): RenderedMail {
  const text = [
    `Your Mantle sign-in code is ${code}.`,
    '',
    `It works for ${minutes} minutes and only once. Type it in the browser where you asked for it.`,
    'Or open this link to sign in on any device:',
    link,
    '',
    'If you did not ask for this, you can ignore this email. Nothing happens unless the code is used.',
    '',
    'Mantle',
  ].join('\n');
  const html = `<!doctype html><html lang="en"><body style="margin:0;background:#F5F1E8;font-family:Helvetica,Arial,sans-serif;color:#1E1B18">
<div style="max-width:480px;margin:0 auto;padding:32px 24px">
<p style="font-family:Georgia,serif;font-size:24px;margin:0 0 24px">Mantle</p>
<p style="font-size:16px;line-height:1.5;margin:0 0 16px">Your sign-in code is</p>
<p style="font-size:32px;font-weight:600;letter-spacing:4px;margin:0 0 16px">${esc(code)}</p>
<p style="font-size:15px;line-height:1.5;margin:0 0 24px">It works for ${minutes} minutes and only once. Type it in the browser where you asked for it.</p>
<p style="margin:0 0 32px"><a href="${esc(link)}" style="display:inline-block;background:#AB4929;color:#FAF8F3;text-decoration:none;padding:12px 20px;border-radius:999px;font-size:16px">Sign in to Mantle</a></p>
<p style="font-size:13px;line-height:1.5;color:#635B51;margin:0">If you did not ask for this, you can ignore this email. Nothing happens unless the code is used.</p>
</div></body></html>`;
  return { subject: 'Your Mantle sign-in code', text, html };
}
