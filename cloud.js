// Accès à la base en ligne (Supabase). Seules des données déjà chiffrées passent par ces fonctions.
"use strict";
const cloud = (() => {
  const { url = "", key = "" } = window.CONFIG || {};
  const base = url.replace(/\/+$/, "");
  let session = null;
  try { session = JSON.parse(localStorage.getItem("session")); } catch {}

  function keep(data) {
    session = data && { access: data.access_token, refresh: data.refresh_token,
      expires: Date.now() + (data.expires_in || 3600) * 1000, id: data.user?.id, email: data.user?.email };
    try { session ? localStorage.setItem("session", JSON.stringify(session)) : localStorage.removeItem("session"); } catch {}
  }
  async function request(path, { method = "GET", body, headers = {}, token, raw } = {}) {
    const h = { apikey: key, ...headers };
    if (token) h.Authorization = "Bearer " + token;
    let payload = body;
    if (body && !(body instanceof Uint8Array)) { h["Content-Type"] = "application/json"; payload = JSON.stringify(body); }
    let res;
    try { res = await fetch(base + path, { method, headers: h, body: payload }); }
    catch { throw new Error("Pas de connexion internet."); }
    if (!res.ok) {
      const info = await res.json().catch(() => ({}));
      const error = new Error(info.msg || info.error_description || info.message || "Erreur du serveur (" + res.status + ")");
      error.status = res.status;
      throw error;
    }
    if (raw) return new Uint8Array(await res.arrayBuffer());
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  }
  let refreshing = null;
  async function token() {
    if (!session) throw new Error("Reconnecte-toi.");
    if (Date.now() > session.expires - 60000) {
      refreshing ||= request("/auth/v1/token?grant_type=refresh_token", { method: "POST", body: { refresh_token: session.refresh } })
        .then(keep)
        .catch(error => { if (error.status === 400 || error.status === 401) keep(null); throw error; })
        .finally(() => { refreshing = null; });
      await refreshing;
    }
    return session.access;
  }
  const api = async (path, options = {}) => request(path, { ...options, token: await token() });
  const back = () => "?redirect_to=" + encodeURIComponent(location.origin + location.pathname);
  const path = id => `${session.id}/${id}`;

  return {
    configured: !!(base && key),
    get email() { return session?.email; },
    get signedIn() { return !!session; },

    async signIn(email, password) {
      keep(await request("/auth/v1/token?grant_type=password", { method: "POST", body: { email, password } }));
    },
    // Renvoie false si l'adresse e-mail doit d'abord être confirmée.
    async signUp(email, password) {
      const data = await request("/auth/v1/signup" + back(), { method: "POST", body: { email, password } });
      if (data?.access_token) keep(data);
      return !!data?.access_token;
    },
    recover: email => request("/auth/v1/recover" + back(), { method: "POST", body: { email } }),
    // Retour depuis un lien reçu par e-mail.
    async fromLink(params) {
      const access = params.get("access_token");
      const user = await request("/auth/v1/user", { token: access });
      keep({ access_token: access, refresh_token: params.get("refresh_token"), expires_in: Number(params.get("expires_in")), user });
    },
    setPassword: password => api("/auth/v1/user", { method: "PUT", body: { password } }),
    async signOut() {
      try { await api("/auth/v1/logout", { method: "POST" }); } catch {}
      keep(null);
    },

    async coffre() { return (await api("/rest/v1/coffres?select=vault,folders"))[0] || null; },
    // Création simple : échoue si un coffre existe déjà, pour ne jamais écraser sa clé.
    createCoffre: vault => api("/rest/v1/coffres", { method: "POST", body: { vault } }),
    updateCoffre: fields => api("/rest/v1/coffres?user_id=eq." + session.id, { method: "PATCH", body: fields }),

    async docs() {
      const all = [];
      for (;;) {
        const page = await api(`/rest/v1/documents?select=id,box&order=id&limit=500&offset=${all.length}`);
        all.push(...page);
        if (page.length < 500) return all;
      }
    },
    putDoc: (id, box) => api("/rest/v1/documents?on_conflict=user_id,id",
      { method: "POST", headers: { Prefer: "resolution=merge-duplicates" }, body: { id, box } }),
    putFile: (id, bytes) => api("/storage/v1/object/coffre/" + path(id),
      { method: "POST", headers: { "x-upsert": "true", "Content-Type": "application/octet-stream" }, body: bytes }),
    getFile: id => api("/storage/v1/object/authenticated/coffre/" + path(id), { raw: true }),
    async remove(ids) {
      for (let i = 0; i < ids.length; i += 100) {
        const part = ids.slice(i, i + 100);
        await api("/storage/v1/object/coffre", { method: "DELETE", body: { prefixes: part.map(path) } });
        await api(`/rest/v1/documents?id=in.(${part.map(id => encodeURIComponent(`"${id}"`)).join(",")})`, { method: "DELETE" });
      }
    },
    async deleteAccount() {
      const ids = (await this.docs()).map(d => d.id);
      await this.remove(ids);
      await api("/rest/v1/rpc/delete_account", { method: "POST", body: {} });
      keep(null);
    }
  };
})();
