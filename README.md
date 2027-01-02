# 🍎 App Store Connect MCP Server

[![npm version](https://img.shields.io/npm/v/@rileywebb.dev/appstore-connect-mcp.svg)](https://www.npmjs.com/package/@rileywebb.dev/appstore-connect-mcp)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![Node.js Version](https://img.shields.io/badge/node-%3E%3D18-brightgreen.svg)](https://nodejs.org/)

A Model Context Protocol (MCP) server that connects AI assistants like **Claude Desktop**, **Cursor**, **Windsurf**, and **VS Code** to the **Apple App Store Connect API**. 

Automate TestFlight builds, customer review analysis, app metadata updates, and sales reports directly inside your AI coding workflow.

---

## 💡 Quickstart (npx)

No need to clone or build manually! You can run this MCP server directly using `npx`.

### 1. Generate App Store Connect API Key
1. Log into [App Store Connect](https://appstoreconnect.apple.com/).
2. Navigate to **Users and Access** ➔ **Integrations** ➔ **App Store Connect API**.
3. Click **Generate API Key** (Admin or App Manager role recommended).
4. Download the `.p8` key file and note your **Key ID** and **Issuer ID**.

---

### 2. Add to Your MCP Client

#### 🟢 Claude Desktop
Add this to `~/Library/Application Support/Claude/claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "appstore-connect": {
      "command": "npx",
      "args": ["-y", "@rileywebb.dev/appstore-connect-mcp"],
      "env": {
        "APPLE_KEY_ID": "YOUR_KEY_ID",
        "APPLE_ISSUER_ID": "YOUR_ISSUER_ID",
        "APPLE_PRIVATE_KEY": "-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----"
      }
    }
  }
}
```
⚡ Cursor
Add this to ~/.cursor/mcp.json or under Cursor Settings ➔ Features ➔ MCP:
```json
{
  "mcpServers": {
    "appstore-connect": {
      "command": "npx",
      "args": ["-y", "@rileywebb.dev/appstore-connect-mcp"],
      "env": {
        "APPLE_KEY_ID": "YOUR_KEY_ID",
        "APPLE_ISSUER_ID": "YOUR_ISSUER_ID",
        "APPLE_PRIVATE_KEY": "YOUR_PRIVATE_KEY_BASE64_OR_RAW"
      }
    }
  }
}
```
🏄 Windsurf
Add this to ~/.codeium/windsurf/mcp_config.json:
```json
JSON
{
  "mcpServers": {
    "appstore-connect": {
      "command": "npx",
      "args": ["-y", "@rileywebb.dev/appstore-connect-mcp"],
      "env": {
        "APPLE_KEY_ID": "YOUR_KEY_ID",
        "APPLE_ISSUER_ID": "YOUR_ISSUER_ID",
        "APPLE_PRIVATE_KEY": "YOUR_PRIVATE_KEY"
      }
    }
  }
}
```
🛠️ Features
📱 App Management: View apps, query version statuses, edit localizations & release notes.

✈️ TestFlight Integration: List builds, manage beta testing groups, and add/remove beta testers.

🔎 App Review: See what was rejected, fix it and resubmit.

💬 Customer Reviews: Read, summarize, and draft responses to user reviews.

📊 Analytics & Sales: Get units and proceeds from sales reports, and download Apple's analytics reports.

🧰 Everything else: Call any of the 1,300+ operations Apple documents, such as screenshots, subscriptions, app events, certificates, devices, users, Xcode Cloud and Game Center.

🔐 Dual Auth Support: Supports direct local API Key authentication or remote OAuth 2.0 (via Auth0).

💬 Example Prompts
Once configured, try asking your AI assistant:

"Show me the latest TestFlight builds for my app and their processing status."

"What are the most recent 1-star reviews on the App Store and summarize user complaints?"

"Update the release notes for version 1.2.0 in English (US)."

"Give me a summary of app downloads for the past 14 days."

🔎 Fixing an App Review rejection
Apple's API says *what* was rejected but not *why*: it has no access to App Review's messages. Copy the message from App Store Connect (**Apps** ➔ **View App Review Issues & Messages**) into your chat. Replies to App Review are sent there too.

| Step | Tool |
| :--- | :--- |
| See open submissions and rejected items | `get_review_status` |
| Read or change the contact, demo account and reviewer notes | `get_review_details`, `update_review_details` |
| Upload a demo video or document (not over HTTP) | `add_review_attachment` |
| Swap in a fixed build | `attach_build_to_version` |
| Mark a rejected item as fixed, or drop it | `resolve_review_item`, `remove_review_item` |
| Submit, resubmit or withdraw | `submit_for_review`, `cancel_review` |

`remove_review_item`, `submit_for_review` and `cancel_review` do nothing without `confirm: true`.

🧰 Calling any endpoint
For anything without a tool of its own, these reach every operation in Apple's [OpenAPI specification](https://developer.apple.com/documentation/appstoreconnectapi). A request that doesn't match the specification is refused, with the reason, before it is sent.

| Step | Tool |
| :--- | :--- |
| Search the API | `find_endpoints` |
| See an endpoint's query parameters and body | `describe_endpoint` |
| Call a `GET` endpoint, including gzipped reports | `read_endpoint` |
| Call a `POST`, `PATCH` or `DELETE` endpoint | `write_endpoint` |
| Upload a screenshot, preview, build or other file (not over HTTP) | `upload_asset` |

`write_endpoint` does nothing without `confirm: true`. What it can change depends on your API key's role, so give the key no more access than you need.

📊 Sales and analytics
`get_sales_data` needs your vendor number, which is at the top of **Payments and Financial Reports** in App Store Connect. Set `APPLE_VENDOR_NUMBER`, or pass `vendorNumber`.

`get_analytics` lists the reports Apple generates for an app, and downloads one by its `reportId`. Apple generates none until someone asks: create a report request once with `write_endpoint` and `POST /v1/analyticsReportRequests`, and the first reports arrive in 1 to 2 days.

🔑 Environment Variables
| Variable | Required | Description |
| :--- | :--- | :--- |
| `APPLE_KEY_ID` | **Yes** | Your App Store Connect API Key ID |
| `APPLE_ISSUER_ID` | **Yes** | Your App Store Connect Issuer ID |
| `APPLE_PRIVATE_KEY` | **Yes** | Raw PEM content or Base64-encoded string of your `.p8` key |
| `APPLE_VENDOR_NUMBER` | For sales reports | Your vendor number, unless you pass it to `get_sales_data` |
| `APPLE_BUNDLE_ID` | Optional | Restrict tool scope to a specific app bundle ID |
| `APPLE_APP_STORE_ID` | Optional | Restrict tool scope to a specific App Store ID |
| `OAUTH_ENABLED` | Optional | Set `true` if deploying as a remote server via OAuth 2.0 |

These apply only to the HTTP server (`--http`):

| Variable | Default | Description |
| :--- | :--- | :--- |
| `PORT` | `3001` | Port to listen on |
| `HOST` | `127.0.0.1` (`0.0.0.0` with OAuth) | Address to listen on. Without `OAUTH_ENABLED=true` or `MCP_AUTH_TOKEN`, the server refuses to start on anything but this computer's own address |
| `MCP_AUTH_TOKEN` | none | Shared token that callers must send as `Authorization: Bearer <token>`. Not used when OAuth is on |
| `CORS_ORIGIN` | `*` with OAuth or a token | A web origin allowed to call the server. With neither, only pages on this computer and this origin are allowed, and `*` is ignored |

With neither OAuth nor a token, the HTTP server answers only requests addressed to `localhost`, `127.0.0.1` or `::1`. To put it behind a tunnel or reverse proxy, set one of them.

🔐 OAuth mode
These apply only to the HTTP server (`--http`) with `OAUTH_ENABLED=true`. Despite their names, the `STYTCH_` variables are the ones to set for Auth0 too:

| Variable | Required | Description |
| :--- | :--- | :--- |
| `STYTCH_PROJECT_DOMAIN` | **Yes** | The provider's issuer URL with no trailing slash, such as `https://your-tenant.auth0.com` |
| `STYTCH_PROJECT_ID` | **Yes** | The audience that access tokens must be for. In Auth0, your API's identifier |
| `STYTCH_JWKS_URI` | Optional | Where the provider publishes its signing keys. Defaults to `/.well-known/jwks.json` on the issuer |
| `AUTH0_MANAGEMENT_CLIENT_ID` | For `/register` | Client ID of an Auth0 application allowed to call the Management API, with the `create:clients`, `update:clients`, `read:connections` and `update:connections` scopes |
| `AUTH0_MANAGEMENT_CLIENT_SECRET` | For `/register` | That application's client secret |
| `OAUTH_REDIRECT_ORIGINS` | Optional | Comma-separated origins that clients may send users back to after sign-in. Defaults to `https://claude.ai`, which covers Claude on the web, desktop and mobile. An origin must use HTTPS, except on the user's own computer |

Without the two `AUTH0_MANAGEMENT_` variables, clients can't register themselves: `/register` answers 503.

`/register` needs no sign-in, so it only creates clients whose `redirect_uris` are all on `OAUTH_REDIRECT_ORIGINS`, and at most 10 per address and 30 in total every 15 minutes. Setting the variable replaces the default. Claude Code signs in through a random port on `localhost`; to allow it as well, use `OAUTH_REDIRECT_ORIGINS=https://claude.ai,http://localhost`. A `http://localhost` entry without a port allows every port.

JWT access tokens must be signed by the provider and issued for `STYTCH_PROJECT_ID`. Opaque access tokens are checked with the provider's `/userinfo`, which doesn't say what a token was issued for, so the server accepts an opaque token issued to **any** application in the same tenant. Use a tenant where every user and application may use your App Store Connect key.

💻 Local Development
If you want to contribute or modify the source code locally:

Bash
```bash
# 1. Clone repo
git clone [https://github.com/riley-wv/appstore-connect-mcp.git](https://github.com/riley-wv/appstore-connect-mcp.git)
cd appstore-connect-mcp

# 2. Install & build
npm install
npm run build

# 3. Test locally
npm start
```
After Apple updates its API, run `npm run update-api` to get the new specification, then `npm run build && npm test`.

🤝 Contributing & Support
Feel free to open an Issue for bug reports, missing App Store Connect endpoints, or feature requests!

License: MIT
