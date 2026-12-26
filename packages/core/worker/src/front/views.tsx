/** @jsxImportSource hono/jsx */
// The server-rendered sign-in pages (hono/jsx): no app JS is served before sign-in. Every page links /auth.css and /auth.js.
import { raw } from 'hono/html';
import type { FC, PropsWithChildren } from 'hono/jsx';
import { WORDMARK_SVG } from './brand.ts';

export const Layout: FC<PropsWithChildren<{ title: string; wide?: boolean }>> = ({ title, wide, children }) => (
  <html lang="en">
    <head>
      <meta charset="utf-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, viewport-fit=cover" />
      <meta name="robots" content="noindex" />
      <title>{title}</title>
      <link rel="manifest" href="/manifest.webmanifest" />
      <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
      <link rel="icon" href="/favicon-32.png" sizes="32x32" type="image/png" />
      <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
      <link rel="stylesheet" href="/auth.css" />
    </head>
    <body>
      <main class={wide ? 'wide' : undefined}>{children}</main>
      <script src="/auth.js" defer></script>
    </body>
  </html>
);

const Wordmark = () => <div class="wordmark-box" aria-label="Mantle">{raw(WORDMARK_SVG.replace('<svg ', '<svg class="wordmark" '))}</div>;

const GoogleG = () => (
  <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
    <path fill="#4285F4" d="M22 12.2c0-.7-.1-1.4-.2-2H12v3.8h5.6a4.8 4.8 0 01-2.1 3.1v2.6h3.4c2-1.8 3.1-4.5 3.1-7.5z" />
    <path fill="#34A853" d="M12 22c2.8 0 5.2-.9 6.9-2.5l-3.4-2.6c-.9.6-2.1 1-3.5 1-2.7 0-5-1.8-5.8-4.3H2.7v2.7A10 10 0 0012 22z" />
    <path fill="#FBBC05" d="M6.2 13.6a6 6 0 010-3.8V7.1H2.7a10 10 0 000 9.2z" />
    <path fill="#EA4335" d="M12 5.9c1.5 0 2.9.5 4 1.5l3-3A10 10 0 002.7 7.1l3.5 2.7C7 7.7 9.3 5.9 12 5.9z" />
  </svg>
);

const AppleLogo = () => (
  <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true">
    <path d="M16.36 12.66c-.02-2.06 1.68-3.05 1.76-3.1-.96-1.4-2.46-1.6-2.99-1.62-1.27-.13-2.48.75-3.13.75-.64 0-1.64-.73-2.7-.71-1.39.02-2.67.81-3.39 2.05-1.45 2.51-.37 6.23 1.04 8.27.69 1 1.51 2.12 2.59 2.08 1.04-.04 1.43-.67 2.69-.67 1.25 0 1.61.67 2.7.65 1.12-.02 1.83-1.01 2.51-2.01.79-1.15 1.12-2.27 1.14-2.33-.02-.01-2.2-.84-2.22-3.36zM14.3 6.6c.57-.7.96-1.66.85-2.62-.83.03-1.83.55-2.42 1.25-.53.61-.99 1.6-.87 2.54.92.07 1.87-.47 2.44-1.17z" />
  </svg>
);

/** The sentences that explain a refused step. Keys are the error codes the routes redirect with. */
export const ERRORS: Record<string, string> = {
  not_allowed: 'That address is not in a family on Mantle. Ask a family member to invite you.',
  other_family: 'That email already belongs to another family. Use a different email, or ask for a new invitation.',
  email_in_use: 'That email is already in use in this family.',
  invite_gone: 'That invitation has ended or was already used. Ask for a new one.',
  plan_limit: 'This family has no room for another member on its plan. Ask the primary member to look at the plan.',
  google: 'Google sign-in did not work. Try again.',
  apple: 'Apple sign-in did not work. Try again.',
  email: 'Enter a valid email address.',
  rate_limited: 'Too many tries. Wait a few minutes and try again.',
  wrong_code: 'That code is not right. Check the email and try again.',
  expired: 'That code has expired. Ask for a new one.',
  too_many: 'Too many wrong codes. Ask for a new one.',
  off: 'Email sign-in is not on for this site.',
};

export interface SignInProps {
  devMembers: { id: string; name: string }[] | null;
  google: boolean;
  /** Sign in with Apple (web Services ID) is configured. */
  apple?: boolean;
  /** Email sign-in is on (MAILER set). */
  email: boolean;
  signUpOpen: boolean;
  /** True for a single fixed household (self-hosted); false when the front serves many households. */
  privateSite?: boolean;
  error?: string;
  /** No household is set up here yet: nobody can sign in, so the page only says how to set one up. */
  notSetUp?: boolean;
  /** Where sign-in leads, validated ('/' when none): carried into every sign-in method. */
  next?: string;
  /** What the email box holds again after an error. */
  email_value?: string;
  /** Which page this is: /signin, or /signup (only where sign-up is open). Both do the same thing: a known address signs in. */
  mode?: 'signin' | 'signup';
}

export const SignInPage: FC<SignInProps> = (props) => (
  <Layout title={props.mode === 'signup' ? 'Sign up' : 'Sign in'}>
    <Wordmark />
    {props.signUpOpen && !props.notSetUp && <SignInTabs mode={props.mode ?? 'signin'} next={props.next ?? '/'} />}
    <h1>{props.notSetUp ? 'Set up your family' : props.mode === 'signup' ? 'Start your household' : 'Sign in to Mantle'}</h1>
    {props.notSetUp ? (
      <>
        <p class="err" role="alert">Household not set up — run npm run household:import</p>
        <p class="note">Private site. Only family members can sign in.</p>
      </>
    ) : (
      <SignInMethods {...props} />
    )}
  </Layout>
);

/** Sign in and Sign up, side by side: two pages with their own address. */
const SignInTabs: FC<{ mode: 'signin' | 'signup'; next: string }> = ({ mode, next }) => {
  const query = next === '/' ? '' : `?next=${encodeURIComponent(next)}`;
  return (
    <nav class="tabs" aria-label="Sign in or sign up">
      <a href={`/signin${query}`} aria-current={mode === 'signin' ? 'page' : undefined}>
        Sign in
      </a>
      <a href={`/signup${query}`} aria-current={mode === 'signup' ? 'page' : undefined}>
        Sign up
      </a>
    </nav>
  );
};

const SignInMethods: FC<SignInProps> = ({ devMembers, google, apple = false, email, error, next = '/', email_value, signUpOpen, privateSite = true, mode }) => (
  <>
    {devMembers && mode !== 'signup' && (
      <section class="stack" aria-label="Local development sign-in">
        {devMembers.map((m) => (
          <button type="button" data-dev-member={m.id} data-next={next}>
            Sign in as {m.name}
          </button>
        ))}
        <p class="note">Local development only.</p>
      </section>
    )}
    {apple && (
      <div class="stack">
        <a class="btn" href={`/api/auth/apple/start?next=${encodeURIComponent(next)}`}>
          <AppleLogo />
          Continue with Apple
        </a>
      </div>
    )}
    {google && (
      <div class="stack">
        <a class="btn" href={`/api/auth/google/start?next=${encodeURIComponent(next)}`}>
          <GoogleG />
          Continue with Google
        </a>
      </div>
    )}
    {(google || apple) && email && <div class="or">or use your email</div>}
    {email && <EmailForm next={next} value={email_value} from={mode} />}
    {!email && !google && !apple && <p class="note">Sign-in is not set up on this site yet.</p>}
    {mode !== 'signup' && (
      <div class="stack foot">
        <a class="btn alt" href={`/signin/device${next === '/' ? '' : `?next=${encodeURIComponent(next)}`}`}>
          Use another signed-in device
        </a>
      </div>
    )}
    <p class="err" id="err" role="alert">
      {error ? ERRORS[error] ?? '' : ''}
    </p>
    {/* where anyone may start a household, the page is not private */}
    {!signUpOpen && (
      <p class="note">
        {privateSite
          ? 'Private site. Only family members can sign in.'
          : "Sign-up isn't available right now. Already have an account? Sign in."}
      </p>
    )}
  </>
);

const EmailForm: FC<{ next: string; value?: string; from?: 'signin' | 'signup' }> = ({ next, value, from }) => (
  <form class="stack" action="/signin/email" method="post">
    {from === 'signup' && <input type="hidden" name="from" value="signup" />}
    <input type="hidden" name="next" value={next} />
    <input type="email" name="email" value={value ?? ''} placeholder="you@example.com" autocomplete="email" inputmode="email" autocapitalize="none" required />
    <button type="submit">Email me a code</button>
    <p class="note">No password to remember. We email you a 6‑digit code.</p>
  </form>
);

export interface CodePageProps {
  email: string;
  /** Seconds until a new code may be asked for. */
  resendWait: number;
  error?: string;
  next?: string;
}

/** The code page: the six-digit box, and the resend and the other address below it. */
export const CodePage: FC<CodePageProps> = ({ email, resendWait, error, next }) => (
  <Layout title="Check your email">
    <Wordmark />
    <h1>Check your email</h1>
    <p>
      We sent a 6‑digit code to <b>{email}</b>. It works for 10 minutes. You can also tap the link in the same email.
    </p>
    <form class="stack" action="/signin/code" method="post">
      <input type="hidden" name="next" value={next ?? '/'} />
      <input class="otp" type="text" name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength={6} aria-label="6-digit code" required />
      <button type="submit">Continue</button>
    </form>
    <form class="stack foot" action="/signin/email" method="post">
      <input type="hidden" name="email" value={email} />
      <input type="hidden" name="next" value={next ?? '/'} />
      <button type="submit" id="resend" class="btn alt" data-wait={resendWait} data-label="Resend code" disabled={resendWait > 0}>
        {resendWait > 0 ? `Resend code in ${formatWait(resendWait)}` : 'Resend code'}
      </button>
    </form>
    <p class="foot">
      <a class="link" href="/signin">Use a different email</a>
    </p>
    <p class="err" id="err" role="alert">
      {error ? ERRORS[error] ?? '' : ''}
    </p>
    <p class="note">Nothing yet? Check spam, or wait for the timer and ask for a new code.</p>
  </Layout>
);

/** m:ss, for the resend timer (its first rendering; auth.js counts down from there). */
export const formatWait = (seconds: number): string => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;

/** The one-tap link: GET only shows this. Only its POST signs in, so a link scanner that opens the link does not use it. */
export const LinkConfirmPage: FC<{ token: string; email: string; next?: string }> = ({ token, email, next = '/' }) => (
  <Layout title="Sign in">
    <Wordmark />
    <h1>Sign in to Mantle</h1>
    <p>
      Sign in as <b>{email}</b>. This signs in this browser for 30 days. The link works once.
    </p>
    <form class="stack" action="/signin/code" method="post">
      <input type="hidden" name="t" value={token} />
      <input type="hidden" name="next" value={next} />
      <button type="submit">Sign in</button>
    </form>
  </Layout>
);

export interface LinkPageProps {
  /** The token from the link (empty when the link is not valid) */
  token: string;
  /** The member the link signs in; null when the link is expired, used or unknown */
  member: { name: string } | null;
  error?: string;
  /** Validated next to keep through the POST ('/' when none) */
  next?: string;
}

/** Operator-minted member link (POST /api/operator/signin-link). GET shows the button; only its POST signs in. */
export const LinkPage: FC<LinkPageProps> = ({ token, member, error, next = '/' }) => (
  <Layout title="Sign in">
    <Wordmark />
    {member ? (
      <>
        <h1>Sign in as {member.name}</h1>
        <p>This signs in this browser for 30 days. The link works once.</p>
        <form class="stack" action="/signin/link" method="post">
          <input type="hidden" name="t" value={token} />
          <input type="hidden" name="next" value={next} />
          <button type="submit">Sign in as {member.name}</button>
        </form>
      </>
    ) : (
      <>
        <h1>This link can't be used</h1>
        <p>It has expired or was already used. Ask for a new sign-in link and try again.</p>
        <p class="err" role="alert">
          {error ? ERRORS[error] ?? '' : ''}
        </p>
      </>
    )}
  </Layout>
);

/** An invitation as the invited person reads it: who invited them, to which family, and the ways in. */
export interface JoinPageProps {
  familyName: string;
  inviterName: string;
  /** The name the invitation creates a member with (a new adult); null when it claims an existing member. */
  newName: string | null;
  google: boolean;
  apple?: boolean;
  email: boolean;
}

export const JoinPage: FC<JoinPageProps> = ({ familyName, inviterName, newName, google, apple = false, email }) => (
  <Layout title="Join the family">
    <Wordmark />
    <h1>Join {familyName}</h1>
    <div class="join-card">
      <b>{inviterName}</b> invited you to <b>{familyName}</b>
      {newName ? ` as ${newName}` : ''}. The invitation works once and ends in 7 days.
    </div>
    {apple && (
      <div class="stack">
        <a class="btn" href="/api/auth/apple/start?next=%2F">
          <AppleLogo />
          Continue with Apple
        </a>
      </div>
    )}
    {google && (
      <div class="stack">
        <a class="btn" href="/api/auth/google/start?next=%2F">
          <GoogleG />
          Continue with Google
        </a>
      </div>
    )}
    {(google || apple) && email && <div class="or">or use your email</div>}
    {email && <EmailForm next="/" />}
    <p class="note">Use the address you want on your account. It must be the one you sign in with.</p>
  </Layout>
);

export interface PairPageProps {
  /** 'pair': a shared frame. 'signin': another phone or laptop, signed in as the approver. */
  from: 'pair' | 'signin';
  /** null when pairing could not start (rate limit or too many pending) */
  pairing: { code: string; expires_at: number; qr_svg: string } | null;
  /** Validated next for the "Back to sign-in" link (phone or laptop pairing only) */
  next?: string;
}

const PAIR_COPY: Record<'pair' | 'signin', { title: string; lead: string; choice: string; ask: string }> = {
  pair: {
    title: 'Set up this frame',
    lead: 'Approve it once from a phone that is already signed in to your household.',
    choice: 'Shared frame',
    ask: 'Name this frame, like Kitchen',
  },
  signin: {
    title: 'Sign in on this device',
    lead: "Approve it from a phone or laptop you're already signed in on. It stays signed in for 30 days.",
    choice: 'Phone or laptop',
    ask: 'Choose Phone or laptop, then approve',
  },
};

/** The pairing screen: the code and QR, polled by auth.js until a signed-in member approves it. Fits 1280x800 and 390x844. */
export const PairPage: FC<PairPageProps> = ({ from, pairing, next }) => {
  const copy = PAIR_COPY[from];
  return (
    <Layout title={copy.title} wide>
      <div class="pair" data-expires={pairing?.expires_at}>
        <div class="pair-l">
          <Wordmark />
          <h1>{copy.title}</h1>
          <p>{copy.lead}</p>
          <ol class="steps">
            <li>
              <b>1</b>
              <span>
                On your phone, open Mantle, go to Settings, then Devices, then <b>Pair a frame or tablet</b>
              </span>
            </li>
            <li>
              <b>2</b>
              <span>Type the code shown here, or scan the QR code</span>
            </li>
            <li>
              <b>3</b>
              <span>{copy.ask}</span>
            </li>
          </ol>
          {from === 'signin' && (
            <p class="foot">
              <a class="link" href={`/signin${next && next !== '/' ? `?next=${encodeURIComponent(next)}` : ''}`}>
                Back to sign-in
              </a>
            </p>
          )}
        </div>
        <div class="pair-r">
          {pairing ? (
            <>
              <div class="label">Code</div>
              <div class="code" id="pair-code" aria-live="polite">
                {pairing.code.slice(0, 3)}
                <span class="gap"> </span>
                {pairing.code.slice(3)}
              </div>
              <div class="timer" id="pair-timer">Expires in 10:00</div>
              <div class="qr" aria-label="QR code for the approval page">
                {raw(pairing.qr_svg)}
              </div>
              <div class="waiting" id="pair-status">
                <span class="pulse"></span>Waiting for approval
              </div>
            </>
          ) : (
            <>
              <div class="label">Code</div>
              <p>Too many attempts right now. Wait a minute, then reload this page.</p>
            </>
          )}

        </div>
      </div>
      <p id="err" class="err" role="alert"></p>
    </Layout>
  );
};

/** A page that says one thing: a link or invitation that cannot be used any more, or (signedIn) a wait, with the way to sign out. */
export const MessagePage: FC<{ title: string; body: string; signedIn?: boolean; back?: { href: string; label: string } }> = ({ title, body, signedIn, back }) => (
  <Layout title={title}>
    <Wordmark />
    <h1>{title}</h1>
    <p>{body}</p>
    {signedIn ? (
      <>
        <button type="button" class="btn alt" data-signout>
          Sign out
        </button>
        <p class="err" id="err" role="alert"></p>
      </>
    ) : (
      <a class="btn" href={back?.href ?? '/signin'}>
        {back?.label ?? 'Back to sign-in'}
      </a>
    )}
  </Layout>
);

/** An app asks to connect (front/oauth.tsx): who it says it is, where the answer goes, and what it may do. */
export const ConsentPage: FC<{ name: string; host: string; member: string; write: boolean; request: string }> = ({ name, host, member, write, request }) => (
  <Layout title="Connect an app">
    <Wordmark />
    <h1>Connect {name}?</h1>
    <p>
      It returns to <b>{host}</b>. Connect only if you started this yourself. It acts as <b>{member}</b>.
    </p>
    <form method="post" action="/oauth/authorize">
      <input type="hidden" name="request" value={request} />
      <fieldset class="choices">
        <legend class="label">What it may do</legend>
        <label class="choice">
          <input type="radio" name="scope" value="read" checked />
          <span>Read</span>
        </label>
        {write ? (
          <label class="choice">
            <input type="radio" name="scope" value="read_write" />
            <span>Read, add and change (never delete)</span>
          </label>
        ) : null}
      </fieldset>
      <div class="stack">
        <button type="submit" name="action" value="allow">
          Connect
        </button>
        <button type="submit" name="action" value="deny" class="btn alt">
          Cancel
        </button>
      </div>
    </form>
    <p class="note">You can disconnect it in Settings, under Connected apps.</p>
  </Layout>
);
