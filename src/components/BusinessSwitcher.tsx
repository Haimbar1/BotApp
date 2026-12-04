import React, { useEffect, useState } from "react";
import { Building2 } from "lucide-react";

interface PortalBusiness {
  id: string;
  name: string;
}

// Switches between the businesses (portal tenants) where this person has access to BotApp.
// The list comes from the portal through /api/switcher/tenants; switching is a regular portal
// SSO sign-in into the chosen business (/api/auth/sso), so the portal re-checks the access.
// Shown only when there are at least two businesses.
export const BusinessSwitcher: React.FC<{ token: string | null }> = ({ token }) => {
  const [tenants, setTenants] = useState<PortalBusiness[]>([]);
  const [current, setCurrent] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const sessionToken = token || localStorage.getItem("cyber_session_token");

  useEffect(() => {
    if (!sessionToken) return;
    let cancelled = false;
    fetch("/api/switcher/tenants", { headers: { Authorization: `Bearer ${sessionToken}` } })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (cancelled || !d) return;
        setTenants(Array.isArray(d.tenants) ? d.tenants : []);
        setCurrent(d.current ?? null);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [sessionToken]);

  if (tenants.length < 2) return null;

  const switchTo = async (id: string) => {
    if (!id || id === current || busy) return;
    setBusy(true);
    try {
      const headers = { "Content-Type": "application/json", Authorization: `Bearer ${sessionToken}` };
      const res = await fetch("/api/switcher/tenant", { method: "POST", headers, body: JSON.stringify({ portalTenantId: Number(id) }) });
      const data = await res.json();
      if (!res.ok || !data.ssoToken) throw new Error(data.error || "failed");
      const ssoRes = await fetch("/api/auth/sso", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token: data.ssoToken }) });
      const ssoData = await ssoRes.json();
      if (!ssoRes.ok || !ssoData.success || !ssoData.token) throw new Error("sso-failed");
      localStorage.setItem("cyber_session_token", ssoData.token);
      window.location.reload();
    } catch {
      window.alert("לא ניתן לעבור לעסק הזה");
      setBusy(false);
    }
  };

  return (
    <label
      title="מעבר בין עסקים"
      className="flex items-center gap-1.5 px-2 py-2 bg-[#171A24] text-slate-300 rounded-xl border border-slate-800 text-xs max-w-[220px]"
    >
      <Building2 className="w-4 h-4 shrink-0 text-sky-400" />
      <select
        value={current ?? ""}
        disabled={busy}
        onChange={(e) => switchTo(e.target.value)}
        aria-label="מעבר בין עסקים"
        className="bg-transparent text-slate-200 outline-none cursor-pointer min-w-0 truncate disabled:opacity-50"
      >
        {current == null && <option value="">בחר עסק</option>}
        {tenants.map((t) => (
          <option key={t.id} value={t.id} className="bg-[#171A24]">
            {t.name || `עסק ${t.id}`}
          </option>
        ))}
      </select>
    </label>
  );
};
