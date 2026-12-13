require("dotenv").config();

(async () => {
  const redirectUri = String(process.env.LETSFG_OAUTH_REDIRECT_URI || "").trim();
  const clientName = String(process.env.LETSFG_OAUTH_CLIENT_NAME || "TAPI").trim();
  if (!redirectUri) throw new Error("Set LETSFG_OAUTH_REDIRECT_URI to the exact public callback URL before registration.");
  const response = await fetch("https://letsfg.co/developers/api/oauth/register", {
    method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({
      client_name: clientName,
      redirect_uris: [redirectUri],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.client_id) throw new Error(`LetsFG OAuth client registration failed (${response.status}): ${String(data.error_description || data.error || "unexpected response").slice(0, 240)}`);
  process.stdout.write(`OAuth client registered. Add this to your secret manager/config:\nLETSFG_OAUTH_CLIENT_ID=${data.client_id}\n`);
})().catch((err) => { process.stderr.write(`${err.message}\n`); process.exitCode = 1; });
