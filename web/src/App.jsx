import { Suspense, lazy, useCallback, useEffect, useMemo, useState } from "react";
import { createApi } from "./api.js";
import { Banner, Icon, Loading, Sheet } from "./ui.jsx";
import { AuthScreen, SetPasswordPage, VerifyEmailPage } from "./Auth.jsx";
import { SessionContext, ROLE_LABEL, canManageTeam, isStaff, isTraveller } from "./session.jsx";
import { LandingPage } from "./LandingPage.jsx";
// Signed-in views load on demand so the landing and sign-in pages stay small.
const TripsView = lazy(() => import("./TripsView.jsx").then((m) => ({ default: m.TripsView })));
const TripView = lazy(() => import("./TripView.jsx").then((m) => ({ default: m.TripView })));
const TravellersView = lazy(() => import("./TravellersView.jsx").then((m) => ({ default: m.TravellersView })));
const MyDetails = lazy(() => import("./Profile.jsx").then((m) => ({ default: m.MyDetails })));
const TeamView = lazy(() => import("./Team.jsx").then((m) => ({ default: m.TeamView })));
const RequestsView = lazy(() => import("./Requests.jsx").then((m) => ({ default: m.RequestsView })));
const DiscoverView = lazy(() => import("./DiscoverView.jsx").then((m) => ({ default: m.DiscoverView })));
const SupportDeskView = lazy(() => import("./SupportDesk.jsx").then((m) => ({ default: m.SupportDeskView })));
const AttentionView = lazy(() => import("./Attention.jsx").then((m) => ({ default: m.AttentionView })));
const OverviewView = lazy(() => import("./Overview.jsx").then((m) => ({ default: m.OverviewView })));

const STORE = "tapi.auth";
const read = () => { try { return JSON.parse(sessionStorage.getItem(STORE) || "null"); } catch (_) { return null; } };
const write = (v) => { try { v ? sessionStorage.setItem(STORE, JSON.stringify(v)) : sessionStorage.removeItem(STORE); } catch (_) { /* private mode */ } };
const API_KEY_PRINCIPAL = { type: "api_key", role: "admin", fullName: "Agency API key", emailVerified: true };

function useHash() {
  const [h, setH] = useState(window.location.hash || "#/trips");
  useEffect(() => { const f = () => setH(window.location.hash || "#/trips"); window.addEventListener("hashchange", f); return () => window.removeEventListener("hashchange", f); }, []);
  return [h, (to) => { window.location.hash = to; }];
}
const tokenOf = (hash) => { const m = hash.match(/[?&]token=([^&]+)/); return m ? decodeURIComponent(m[1]) : ""; };

function VerifyBanner({ api }) {
  const [msg, setMsg] = useState(null);
  async function resend() { try { await api.resendVerification(); setMsg("Sent. Check your inbox."); } catch (e) { setMsg(e.message); } }
  return <Banner tone="warn">Confirm your email to approve and book trips. We sent you a link. <button className="btn ghost sm" onClick={resend} style={{ marginLeft: 6 }}>Send again</button>{msg && <span className="sub"> {msg}</span>}</Banner>;
}

export default function App() {
  const [auth, setAuth] = useState(read);
  const [principal, setPrincipal] = useState(() => { const a = read(); return a ? (a.kind === "session" ? { type: "session", ...a.principal } : API_KEY_PRINCIPAL) : null; });
  const [hash, go] = useHash();
  const [notice, setNotice] = useState(null);
  const [more, setMore] = useState(false);
  const token = auth ? (auth.kind === "session" ? auth.token : auth.key) : "";
  const api = useMemo(() => (token ? createApi({ apiKey: token }) : null), [token]);

  const signOut = useCallback(async (msg) => {
    if (auth && auth.kind === "session") { try { await createApi({ apiKey: auth.token }).logout(); } catch (_) { /* already gone */ } }
    write(null); setAuth(null); setPrincipal(null); setNotice(typeof msg === "string" ? msg : null); go("#/trips");
  }, [auth]); // eslint-disable-line react-hooks/exhaustive-deps
  const onAuthError = useCallback(() => signOut("Your session has ended. Please sign in again."), [signOut]);
  const refreshPrincipal = useCallback(async () => {
    if (!api || !auth || auth.kind !== "session") return;
    try { const me = await api.me(); const p = { ...me }; write({ ...auth, principal: p }); setPrincipal(p); } catch (_) { /* keep what we have */ }
  }, [api, auth]);

  // Login returns the principal without a `type`; /me adds it. Normalise so both paths agree (unverified banner, agent consent).
  function onSession(tok, p0, opts = {}) { const p = { type: "session", ...p0 }; const a = { kind: "session", token: tok, principal: p }; write(a); setAuth(a); setPrincipal(p); setNotice(opts.justSignedUp ? "Account created. We sent a confirmation link to your email. You can plan now, and confirm before booking." : null); go(isStaff(p) ? "#/overview" : "#/trips"); }
  function onApiKey(key) { const a = { kind: "key", key }; write(a); setAuth(a); setPrincipal(API_KEY_PRINCIPAL); go("#/overview"); }

  // Public pages that work signed in or out.
  if (hash.startsWith("#/verify")) return <VerifyEmailPage token={tokenOf(hash)} go={go} onVerified={refreshPrincipal} />;
  if (hash.startsWith("#/reset")) return <SetPasswordPage token={tokenOf(hash)} go={(h) => { write(null); setAuth(null); setPrincipal(null); go(h); }} />;
  if (!api || !principal) {
    const authRoute = hash.startsWith("#/signin") ? "signin" : hash.startsWith("#/signup") ? "signup" : null;
    if (!authRoute) return <LandingPage go={go} />;
    return <><div className="auth-back"><button className="btn ghost sm" onClick={() => go("#/")}>← Back to TAPI</button></div>{notice && <div style={{ padding: "16px 16px 0", maxWidth: 460, margin: "0 auto" }}><Banner tone="info" onClose={() => setNotice(null)}>{notice}</Banner></div>}<AuthScreen key={authRoute} initialMode={authRoute} onSession={onSession} onApiKey={onApiKey} go={go} /></>;
  }

  const staff = isStaff(principal); const trav = isTraveller(principal);
  const nav = trav ? [["trips", "My trips", "trips", "#/trips"], ["discover", "Discover", "search", "#/discover"], ["profile", "My details", "users", "#/profile"]]
    : [["overview", "Overview", "home", "#/overview"], ["trips", "Trips", "trips", "#/trips"], ["discover", "Discover", "search", "#/discover"], ["requests", "Requests", "chat", "#/requests"], ["attention", "Attention", "list", "#/attention"], ...(principal.type === "session" ? [["support", "Support Desk", "chat", "#/support"]] : []), ["clients", "Clients", "users", "#/clients"], ...(canManageTeam(principal) ? [["team", "Team", "list", "#/team"]] : [])];
  const m = hash.match(/^#\/trips\/([0-9a-f-]{36})/i);
  const section = hash.startsWith("#/overview") ? "overview" : hash.startsWith("#/discover") ? "discover" : hash.startsWith("#/profile") ? "profile" : hash.startsWith("#/clients") || hash.startsWith("#/travellers") ? "clients" : hash.startsWith("#/team") ? "team" : hash.startsWith("#/requests") ? "requests" : hash.startsWith("#/attention") ? "attention" : hash.startsWith("#/support") ? "support" : "trips";
  const allowed = nav.some((n) => n[0] === section);
  const unverified = principal.type === "session" && !principal.emailVerified;

  return (
    <SessionContext.Provider value={{ api, principal, signOut, refreshPrincipal }}>
      <div className="app">
        <aside className="sidebar">
          <div className="brand"><img className="brand-mark" src="tapi-mark.svg" alt="TAPI" /><span>TAPI Agent</span></div>
          {nav.map(([id, label, icon, to]) => <button key={id} className="navlink" aria-current={section === id ? "page" : undefined} onClick={() => go(to)}><Icon name={icon} />{label}</button>)}
          <div className="spacer" />
          <div className="userbox"><strong>{principal.fullName}</strong>{principal.type === "session" ? `${ROLE_LABEL[principal.role]} · ${principal.agencyName}` : "Agency admin"}</div>
          <button className="navlink" onClick={() => signOut()}>Sign out</button>
        </aside>
        <main className="main">
          <div className="row between mobile-only" style={{ marginBottom: 12 }}>
            <span className="sub"><strong>{principal.fullName}</strong>{principal.type === "session" ? ` · ${ROLE_LABEL[principal.role]}` : ""}</span>
            <button className="btn ghost sm" onClick={() => signOut()}>Sign out</button>
          </div>
          {notice && <div style={{ marginBottom: 12 }}><Banner tone="info" onClose={() => setNotice(null)}>{notice}</Banner></div>}
          {unverified && <div style={{ marginBottom: 12 }}><VerifyBanner api={api} /></div>}
          <Suspense fallback={<Loading n={2} />}>
          {!allowed ? <Banner tone="warn">That page is not available for your account.</Banner>
            : m ? <TripView api={api} tripId={m[1]} go={go} onAuthError={onAuthError} />
            : section === "clients" && staff ? <TravellersView api={api} onAuthError={onAuthError} />
            : section === "overview" && staff ? <OverviewView go={go} />
            : section === "discover" ? <DiscoverView api={api} go={go} onAuthError={onAuthError} />
            : section === "profile" && trav ? <MyDetails onAuthError={onAuthError} />
            : section === "requests" && staff ? <RequestsView onAuthError={onAuthError} />
            : section === "attention" && staff ? <AttentionView onAuthError={onAuthError} />
            : section === "support" && staff ? <SupportDeskView api={api} onAuthError={onAuthError} />
            : section === "team" ? <TeamView onAuthError={onAuthError} />
            : <TripsView api={api} go={go} onAuthError={onAuthError} />}
          </Suspense>
        </main>
        <nav className="tabbar" aria-label="Main">
          {(nav.length > 5 ? nav.slice(0, 4) : nav).map(([id, label, icon, to]) => <button key={id} aria-current={section === id ? "page" : undefined} onClick={() => go(to)}><Icon name={icon} />{label}</button>)}
          {nav.length > 5 && <button aria-haspopup="dialog" aria-current={nav.slice(4).some((n) => n[0] === section) ? "page" : undefined} onClick={() => setMore(true)}><Icon name="list" />More</button>}
        </nav>
        {more && <Sheet title="More" onClose={() => setMore(false)}>
          <div className="stack" style={{ gap: 4 }}>
            {nav.slice(4).map(([id, label, icon, to]) => <button key={id} className="navlink" aria-current={section === id ? "page" : undefined} onClick={() => { setMore(false); go(to); }}><Icon name={icon} />{label}</button>)}
            <button className="navlink" onClick={() => { setMore(false); signOut(); }}>Sign out</button>
          </div>
        </Sheet>}
      </div>
    </SessionContext.Provider>
  );
}
