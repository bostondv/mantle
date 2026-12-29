# Mantle

Mantle is a family dashboard (calendar, chores, lists, meals, photos) for phones, tablets and wall frames.

![Mantle's Today screen on a tablet, showing a fictional household](docs/images/today.webp)

Mantle is source available under [FSL](LICENSE): you can read, run and change it, but not sell a competing service, and each version becomes Apache 2.0 after two years. To have it hosted for you instead, see [getmantle.fyi](https://www.getmantle.fyi).

## Host it yourself

You get one household on your own Cloudflare account, with every feature on.
It runs on Cloudflare Workers, not Docker.

### What you need

- A [Cloudflare](https://www.cloudflare.com) account with R2 turned on.
- Node.js 22 or newer.
- [pnpm](https://pnpm.io/installation) (CI uses pnpm 12). The scripts also call `npm` and `npx`, which come with Node.

### Install

```sh
git clone https://github.com/bostondv/mantle.git
cd mantle
pnpm install
pnpm exec wrangler login
pnpm run setup
```

Type `pnpm run setup` in full: `pnpm setup` is a different, built-in pnpm command.

The script asks for these, in order (defaults in brackets):

1. **Worker name** [`mantle-self`]
2. **Public origin URL**: answer `https://<worker name>.<your subdomain>.workers.dev`. Your subdomain is shown under Workers & Pages in the Cloudflare dashboard. For your own domain, see [Custom domain](#custom-domain) afterwards.
3. **R2 bucket name for photos** [`<worker name>-photos`]
4. **Household name** [`Our Family`]
5. **Time zone (IANA)** [your computer's time zone]
6. **Primary adult name**
7. **Primary adult email**
8. **Configure Google OAuth now? (y/N)** [`N`]. If you answer `y`, it asks for **Google OAuth Client ID** and **Google OAuth Client Secret**.

It then:

- creates the R2 bucket and a KV namespace named `<worker name>-SHARED_CACHE`
- writes `apps/self/wrangler.jsonc` and `household.json` (both gitignored)
- builds and deploys the Worker, with its Durable Objects
- sets the `SESSION_KEY` and `OPERATOR_TOKEN` secrets (and the Google ones, if given)
- creates your household and prints a one-time sign-in link

Open that link within 10 minutes. It works once.

Run `setup` for the first install only. Running it again rewrites `apps/self/wrangler.jsonc` and replaces the secrets.

#### A new sign-in link

`setup` does not show the operator token, so set one you know, then ask for a link. The member id is the adult's name in lower case with hyphens for spaces and punctuation (`Morgan` is `morgan`).

```sh
export OPERATOR_TOKEN=$(openssl rand -hex 32)
printf %s "$OPERATOR_TOKEN" | pnpm exec wrangler secret put OPERATOR_TOKEN --name mantle-self
pnpm run signin-link morgan --origin https://mantle-self.example.workers.dev --yes-remote
```

In this and the commands below, use your own Worker name, origin and member id.

### Optional extras

#### Custom domain

The domain must be an active zone on your Cloudflare account. In `apps/self/wrangler.jsonc`, add this at the top level, and set `PUBLIC_ORIGIN` under the top-level `vars` to `https://home.example.com`:

```jsonc
"routes": [{ "pattern": "home.example.com", "custom_domain": true }],
```

Then run `pnpm run deploy:self`. See Cloudflare's [Custom Domains](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/) page.

#### Your own Google OAuth client

This adds Google sign-in and Google sync. In the Google Cloud console, enable the Calendar, Tasks and Drive APIs, and create a web application OAuth client with these redirect URIs:

- `<your origin>/api/auth/google/callback` (sign-in)
- `<your origin>/api/google/callback` (sync)

Give the client ID and secret to `setup`, or add them later:

```sh
pnpm exec wrangler secret put GOOGLE_CLIENT_ID --name mantle-self
pnpm exec wrangler secret put GOOGLE_CLIENT_SECRET --name mantle-self
```

#### Email sign-in through Resend

In `apps/self/wrangler.jsonc`, add to the top-level `vars`:

```jsonc
"MAILER": "resend",
"EMAIL_FROM": "Mantle <sign-in@example.com>"
```

Use a sender address your [Resend](https://resend.com) account can send from. Then add the API key and deploy:

```sh
pnpm exec wrangler secret put EMAIL_API_KEY --name mantle-self
pnpm run deploy:self
```

For an app-store reviewer or a shared test account, the `REVIEWER_LOGIN` secret (`address:123456`) fixes that one address's code, which is then not emailed. Anyone who knows it can sign in as that address, so use an account that holds only test data.

### Put it on a screen

- **Tablet:** open `<your origin>/pair` in its browser. On a phone that is signed in, scan the code (or open `<your origin>/pair/approve`) and approve it as **Shared frame**.
- **Android wall frame:** install the [wall-frame app](apps/frame/README.md).

### Upgrade, back up, export and remove

**Upgrade.** Database migrations run by themselves.

```sh
git pull
pnpm install
pnpm run deploy:self
```

Your `apps/self/wrangler.jsonc` is not updated by this. If `apps/self/wrangler.example.jsonc` changed, copy the changes across.

**Back up.** Once the primary adult connects Google under Settings > Sync, the household database is backed up to their Google Drive every night.

**Export.** As an adult, open Settings > Data > **Export everything** for a JSON file of the database. It includes members' email addresses.

Neither the backup nor the export contains the photo files, which are in your R2 bucket, and there is no command to restore from either.

**Remove.** This permanently deletes your data, so export first. [Empty the R2 bucket](https://developers.cloudflare.com/r2/buckets/delete-buckets/) in the dashboard, then:

```sh
pnpm exec wrangler delete --name mantle-self
pnpm exec wrangler kv namespace delete --namespace-id <id of SHARED_CACHE in apps/self/wrangler.jsonc>
pnpm exec wrangler r2 bucket delete mantle-self-photos
```

### What it costs

Cloudflare bills your account for what you use. See the pricing for [Workers](https://developers.cloudflare.com/workers/platform/pricing/), [Durable Objects](https://developers.cloudflare.com/durable-objects/platform/pricing/), [R2](https://developers.cloudflare.com/r2/pricing/), [KV](https://developers.cloudflare.com/kv/platform/pricing/) and [Workers AI](https://developers.cloudflare.com/workers-ai/platform/pricing/) (used to import recipes).

## In this repository

- Self-hosted entry: `apps/self/`
- Wall frame Android kiosk app: [`apps/frame/README.md`](apps/frame/README.md)
- Releases, with the wall frame app ready to install: [latest](https://github.com/bostondv/mantle/releases/latest)
- iOS recipe-import Shortcut: [`docs/ios-shortcut.md`](docs/ios-shortcut.md)

## Connect an assistant (MCP)

Every deployment serves an [MCP](https://modelcontextprotocol.io) server at `<your origin>/mcp` (Streamable HTTP), so Claude, ChatGPT, Claude Code and other assistants can use a household.

**Hosted apps (Claude, ChatGPT connectors):** add `<your origin>/mcp` as a connector. The app sends you to your own server to sign in and choose **Read** or **Read, add and change**. This is OAuth as the MCP authorization spec has it: authorization code with PKCE (S256), Client ID Metadata Documents or Dynamic Client Registration, access tokens for an hour and rotating refresh tokens. It is implemented in core (`front/oauth.tsx`, `oauth/`) with no extra Cloudflare resources; `@cloudflare/workers-oauth-provider` is not used because it needs its own KV namespace.

**Assistants that send a Bearer header:**

1. As an adult, open Settings > Connected apps > Connect an assistant and make a token: **Read only**, or **Read, add and change**. It is shown once.
2. Add the server to the assistant. For Claude Code:

   ```sh
   claude mcp add --transport http mantle https://home.example.com/mcp --header "Authorization: Bearer <token>"
   ```

Either way, the assistant acts as the adult who connected it: calendar, lists, chores, meal plan, recipes and notes, with the same validation and plan limits as the app. It cannot delete or clear anything, or change members, settings or connections. Revoke a token or disconnect an app under Settings > Connected apps; a member who is archived, made a kid or given a new email loses all of theirs.

## Releasing

See [`docs/releasing.md`](docs/releasing.md).

## Contributing

See [`CONTRIBUTING.md`](CONTRIBUTING.md). Pull requests need the [CLA](CLA.md).

## License

This code is licensed under the Functional Source License, Version 1.1, Apache 2.0 Future License (`FSL-1.1-ALv2` / `FSL-1.1-Apache-2.0`). See [`LICENSE`](LICENSE) for full terms.

Parts adapted or copied from other projects stay under their own licences, including the wall frame code adapted from Wes Bos's kiosk, which stays under MIT. See [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).

## Trademarks

The Mantle name and logo are reserved. The license covers the code only and does not grant permission to use the Mantle name, logo, or trademarks.
