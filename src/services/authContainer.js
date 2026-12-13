// One shared auth service wired to the SQL repository and the configured mailer.
const { createAuthService } = require("./authService");
const { Identity } = require("../repositories/identity");
const { getMailer } = require("./mailer");
const { createLoginGuard } = require("./loginGuard");
const { AuthThrottles } = require("../repositories/authThrottles");

let svc;
function getAuthService() {
  if (!svc) svc = createAuthService({ repo: Identity, mailer: getMailer(), guard: process.env.LOGIN_GUARD_DISABLED === "true" ? null : createLoginGuard({ store: AuthThrottles }), baseUrl: process.env.PUBLIC_APP_URL || `http://localhost:${process.env.PORT || 3000}` });
  return svc;
}
module.exports = { getAuthService };
