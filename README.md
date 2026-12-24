# Mantle

Family dashboard (calendar, chores, lists, meals, photos) as one web app for phones, tablets, and wall frames, built on Cloudflare Workers.

- Self-hosted entry: `apps/self/`
- Wall frame Android kiosk app: [`apps/frame/README.md`](apps/frame/README.md)
- Releases, with the wall frame app ready to install: [latest](https://github.com/bostondv/mantle/releases/latest)
- iOS recipe-import Shortcut: [`docs/ios-shortcut.md`](docs/ios-shortcut.md)

## Connect an assistant (MCP)

Every deployment serves an [MCP](https://modelcontextprotocol.io) server at `<your origin>/mcp` (Streamable HTTP), so Claude Code, Claude, ChatGPT and other assistants that can send a Bearer header can use a household.

1. As an adult, open Settings > Connected apps and make a token: **Read only**, or **Read, add and change**. It is shown once.
2. Add the server to the assistant. For Claude Code:

   ```sh
   claude mcp add --transport http mantle https://home.example.com/mcp --header "Authorization: Bearer <token>"
   ```

The assistant acts as the adult who made the token: calendar, lists, chores, meal plan, recipes and notes, with the same validation and plan limits as the app. It cannot delete or clear anything, or change members, settings or connections. Revoke a token in the same place; a member who is archived, made a kid or given a new email loses all of theirs. Clients that only sign in with OAuth are not supported yet.

## Releasing

See [`docs/releasing.md`](docs/releasing.md).

## Contributing

See [`CONTRIBUTING.md`](CONTRIBUTING.md). Pull requests need the [CLA](CLA.md).

## License

This code is licensed under the Functional Source License, Version 1.1, Apache 2.0 Future License (`FSL-1.1-ALv2` / `FSL-1.1-Apache-2.0`). See [`LICENSE`](LICENSE) for full terms.

## Trademarks

The Mantle name and logo are reserved. The license covers the code only and does not grant permission to use the Mantle name, logo, or trademarks.
