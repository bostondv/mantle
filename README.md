# Mantle

Family dashboard (calendar, chores, lists, meals, photos) as one web app for phones, tablets, and wall frames, built on Cloudflare Workers.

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
