/* =========================================================
   RZĄD / SEJM — Centrum Serwera
   Role are stored separately from profiles.role so a player
   can also be a redaktor without losing either permission.
========================================================= */

let govRoles = [];
let govProfiles = [];
let govBillsCache = [];
let govSignedCache = [];
let govVotesCache = [];
let govEditingBillId = null;
let govBillEditorMode = "proposal";
let govAmendmentBillId = null;
let govRealtimeChannel = null;
let govEventsCache = [];
let govEditingEventId = null;

function govEsc(value) {
    if (typeof escapeHtml === "function") return escapeHtml(value ?? "");
    return String(value ?? "").replace(/[&<>"']/g, ch => ({
        "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    })[ch]);
}

function govFormat(value) {
    return govEsc(value)
        .replace(/~~([\s\S]+?)~~/g, "<del>$1</del>")
        .replace(/\r?\n/g, "<br>");
}

function govToday() {
    const d = new Date();
    const local = new Date(d.getTime() - d.getTimezoneOffset() * 60000);
    return local.toISOString().slice(0, 10);
}

function govCanVote() {
    // Administracja prowadzi system; głosują osoby z rangą parlamentarną.
    return govRoles.some(r => r.role === "posel" || r.role === "marszalek_sejmu");
}

function govCanManageVotes() {
    return isAdmin() || govRoles.some(r => r.role === "marszalek_sejmu");
}

function govCanPropose() {
    return isAdmin() || govCanVote();
}

function govProfileName(profile) {
    return profile?.minecraft_nick || profile?.display_name || profile?.username || "Nieznany gracz";
}

function govRoleName(role) {
    return role === "marszalek_sejmu" ? "Marszałek Sejmu" : "Poseł";
}

function govUpdateProfileRole() {
    const baseRole = currentProfile?.role === "admin"
        ? "Administrator"
        : (currentProfile?.role === "redaktor" ? "Redaktor" : "Gracz");
    const extraRoles = govRoles.map(r => govRoleName(r.role));
    const label = $("profileRole");
    if (label) label.textContent = [baseRole, ...extraRoles].join(" · ");
}

function govShowTab(tab) {
    if (tab !== "votes") govStopRealtime();
    document.querySelectorAll("[data-gov-section]").forEach(el => el.classList.add("hidden"));
    const target = document.getElementById(`govSection-${tab}`);
    if (target) target.classList.remove("hidden");
    document.querySelectorAll("[data-gov-tab]").forEach(btn => {
        const active = btn.getAttribute("data-gov-tab") === tab;
        btn.classList.toggle("primary", active);
    });
    if (tab === "state") loadGovState();
    if (tab === "signed") loadGovSignedBills();
    if (tab === "proposals") loadGovProposals();
    if (tab === "votes") {
        govStartRealtime();
        loadGovVotesAndEvents();
    }
    if (tab === "archive") loadGovRejectedBills();
}

async function openGovernment() {
    hideAllPages();
    $("governmentPage").classList.remove("hidden");
    await govLoadMyRoles();
    govShowTab("state");
}

async function govLoadMyRoles() {
    if (!currentUser) return;
    const { data, error } = await supabaseClient
        .from("government_roles")
        .select("user_id, role")
        .eq("user_id", currentUser.id);
    if (error) {
        console.error("government_roles:", error);
        govRoles = [];
    } else {
        govRoles = data || [];
    }
}

async function govLoadProfiles() {
    const { data, error } = await supabaseClient
        .from("profiles")
        .select("id, minecraft_nick, display_name, username")
        .order("minecraft_nick", { ascending: true });
    if (error) throw error;
    govProfiles = data || [];
}

function govFillProfileSelect(id) {
    const select = $(id);
    if (!select) return;
    const previous = select.value;
    select.innerHTML = `<option value="">— wybierz gracza —</option>` + govProfiles.map(p =>
        `<option value="${govEsc(p.id)}">${govEsc(govProfileName(p))}</option>`
    ).join("");
    if (govProfiles.some(p => p.id === previous)) select.value = previous;
}

async function loadGovState() {
    const rolesBox = $("govRolesList");
    const membersBox = $("govMembersList");
    if (!rolesBox || !membersBox) return;
    rolesBox.innerHTML = `<p class="muted">Ładowanie...</p>`;
    membersBox.innerHTML = `<p class="muted">Ładowanie...</p>`;

    await govLoadMyRoles();
    const [{ data: roles, error: roleError }, { data: members, error: memberError }] = await Promise.all([
        supabaseClient.from("government_roles").select("user_id, role, granted_at, minecraft_nick, display_name"),
        supabaseClient.from("government_members").select("*").eq("active", true).order("sort_order").order("position")
    ]);
    if (roleError) rolesBox.innerHTML = `<p class="muted">${govEsc(roleError.message)}</p>`;
    else {
        // Only administrators need the profile directory to assign roles and posts.
        if (isAdmin() && !govProfiles.length) {
            try { await govLoadProfiles(); } catch (e) { console.warn(e); }
        }
        const map = new Map(govProfiles.map(p => [p.id, p]));
        rolesBox.innerHTML = (roles || []).length ? (roles || []).map(r => {
            const p = map.get(r.user_id);
            const displayName = p ? govProfileName(p) : (r.minecraft_nick || r.display_name || "Użytkownik");
            return `<div class="card" style="padding:12px;margin:8px 0;">
                <strong>${govEsc(displayName)}</strong>
                <span class="muted"> — ${govEsc(govRoleName(r.role))}</span>
                ${isAdmin() ? `<button class="danger" style="float:right" onclick="removeGovRole('${govEsc(r.user_id)}','${govEsc(r.role)}')">Odbierz</button>` : ""}
            </div>`;
        }).join("") : `<p class="muted">Nie przypisano jeszcze posłów ani marszałka.</p>`;
    }

    if (memberError) membersBox.innerHTML = `<p class="muted">${govEsc(memberError.message)}</p>`;
    else {
        const map = new Map(govProfiles.map(p => [p.id, p]));
        membersBox.innerHTML = (members || []).length ? (members || []).map(m => {
            const p = map.get(m.user_id);
            const nick = p ? govProfileName(p) : (m.minecraft_nick || m.display_name || "—");
            const displayName = p ? govProfileName(p) : (m.minecraft_nick || m.display_name || nick);
            return `<div class="card" style="padding:12px;margin:8px 0;">
                <strong>${govEsc(m.position)}</strong>
                <span class="muted"> — ${govEsc(displayName)}</span>
                ${isAdmin() ? `<button class="danger" style="float:right" onclick="deleteGovMember(${Number(m.id)})">Usuń</button>` : ""}
            </div>`;
        }).join("") : `<p class="muted">Brak wpisów o składzie rządu. Administrator może dodać stanowiska poniżej.</p>`;
    }

    const adminTools = $("govStateAdminTools");
    if (adminTools) adminTools.classList.toggle("hidden", !isAdmin());
    if (isAdmin()) {
        if (!govProfiles.length) {
            try { await govLoadProfiles(); } catch (e) { console.warn(e); }
        }
        govFillProfileSelect("govRolePlayer");
        govFillProfileSelect("govMemberPlayer");
    }
}

async function addGovRole() {
    if (!isAdmin()) return alert("Tylko administrator może nadawać rangi.");
    const userId = $("govRolePlayer").value;
    const role = $("govRoleType").value;
    if (!userId || !role) return alert("Wybierz gracza i rangę.");
    const profile = govProfiles.find(p => p.id === userId);
    const { error } = await supabaseClient.from("government_roles").upsert({
        user_id: userId, role, granted_by: currentUser.id,
        minecraft_nick: profile?.minecraft_nick || null,
        display_name: profile?.display_name || profile?.username || null
    }, { onConflict: "user_id,role" });
    if (error) return alert(error.message);
    alert("Ranga została nadana.");
    await loadGovState();
}

async function removeGovRole(userId, role) {
    if (!isAdmin() || !confirm("Odebrać tę rangę?")) return;
    const { error } = await supabaseClient.from("government_roles").delete().eq("user_id", userId).eq("role", role);
    if (error) return alert(error.message);
    await loadGovState();
}

async function addGovMember() {
    if (!isAdmin()) return;
    const userId = $("govMemberPlayer").value;
    const position = $("govMemberPosition").value.trim();
    if (!userId || !position) return alert("Wybierz gracza i wpisz stanowisko.");
    const profile = govProfiles.find(p => p.id === userId);
    const { error } = await supabaseClient.from("government_members").insert({
        user_id: userId, position,
        minecraft_nick: profile?.minecraft_nick || null,
        display_name: profile?.display_name || profile?.username || null
    });
    if (error) return alert(error.message);
    $("govMemberPosition").value = "";
    await loadGovState();
}

async function deleteGovMember(id) {
    if (!isAdmin() || !confirm("Usunąć ten wpis ze składu rządu?")) return;
    const { error } = await supabaseClient.from("government_members").delete().eq("id", id);
    if (error) return alert(error.message);
    await loadGovState();
}

function govStartBillEditor(mode, id = null) {
    if (mode === "proposal" && !govCanPropose()) return alert("Tylko poseł lub marszałek może zgłaszać projekty ustaw.");
    if ((mode === "signed_add" || mode === "signed_edit") && !isAdmin()) return;
    govEditingBillId = id;
    govBillEditorMode = mode;
    const bill = id ? [...govBillsCache, ...govSignedCache].find(b => String(b.id) === String(id)) : null;
    $("govBillEditorTitle").textContent = mode === "proposal" ? (id ? "Edytuj projekt ustawy" : "Nowy projekt ustawy") : (mode === "signed_add" ? "Dodaj podpisaną ustawę" : "Edytuj podpisaną ustawę");
    $("govBillNumber").value = bill?.bill_number || "";
    $("govBillTitle").value = bill?.title || "";
    $("govBillSummary").value = bill?.summary || "";
    $("govBillContent").value = bill?.content || "";
    $("govBillEditor").classList.remove("hidden");
    $("govBillEditor").scrollIntoView({ behavior: "smooth", block: "start" });
}

function govCloseBillEditor() {
    $("govBillEditor").classList.add("hidden");
    govEditingBillId = null;
}

function govStrikeSelection(textareaId) {
    const el = $(textareaId);
    if (!el) return;
    const start = el.selectionStart;
    const end = el.selectionEnd;
    const selected = el.value.slice(start, end);
    if (!selected) return alert("Najpierw zaznacz fragment tekstu.");
    const replacement = `~~${selected}~~`;
    el.setRangeText(replacement, start, end, "select");
    el.focus();
}

async function saveGovBill() {
    const title = $("govBillTitle").value.trim();
    const content = $("govBillContent").value.trim();
    if (!title || !content) return alert("Wpisz tytuł i treść ustawy.");
    const data = {
        bill_number: $("govBillNumber").value.trim() || null,
        title,
        summary: $("govBillSummary").value.trim() || null,
        content
    };
    let result;
    if (govEditingBillId) {
        result = await supabaseClient.from("government_bills").update(data).eq("id", govEditingBillId);
    } else {
        const status = govBillEditorMode === "signed_add" ? "signed" : "proposal";
        result = await supabaseClient.from("government_bills").insert({
            ...data,
            status,
            proposer_id: currentUser.id,
            proposer_name: currentProfile?.minecraft_nick || currentProfile?.display_name || currentUser.email,
            signed_at: status === "signed" ? new Date().toISOString() : null
        });
    }
    if (result.error) return alert(result.error.message);
    alert("Ustawa została zapisana.");
    govCloseBillEditor();
    if (govBillEditorMode === "signed_add" || govBillEditorMode === "signed_edit") await loadGovSignedBills();
    else await loadGovProposals();
}

async function loadGovProposals() {
    const box = $("govProposalsList");
    if (!box) return;
    box.innerHTML = `<p class="muted">Ładowanie projektów...</p>`;
    const { data, error } = await supabaseClient.from("government_bills").select("*").eq("status", "proposal").order("created_at", { ascending: false });
    if (error) { box.innerHTML = `<p class="muted">${govEsc(error.message)}</p>`; return; }
    govBillsCache = data || [];
    const createBtn = $("govNewProposalBtn");
    if (createBtn) createBtn.classList.toggle("hidden", !govCanPropose());
    box.innerHTML = govBillsCache.length ? govBillsCache.map(b => `
        <details class="gov-bill-card">
            <summary class="gov-bill-summary">
                <span class="gov-bill-heading">
                    <strong>${govEsc(b.title)}</strong>
                    <span class="muted small">${govEsc(b.bill_number || "Projekt ustawy")} · ${govEsc(b.proposer_name || "Poseł")} · Zgłoszono: ${b.created_at ? new Date(b.created_at).toLocaleDateString("pl-PL") : "—"}</span>
                </span>
                <span class="gov-bill-toggle" aria-hidden="true">⌄</span>
            </summary>
            <div class="gov-bill-body">
                ${b.summary ? `<p class="gov-bill-lead">${govEsc(b.summary)}</p>` : ""}
                <div class="gov-document-text">${govFormat(b.content)}</div>
                <div class="form-actions">
                    ${(b.proposer_id === currentUser.id || isAdmin()) ? `<button onclick="govStartBillEditor('proposal',${Number(b.id)})">✏️ Edytuj</button>` : ""}
                    ${govCanManageVotes() ? `<button class="primary" onclick="startGovVote(${Number(b.id)})">🗳️ Otwórz głosowanie</button>` : ""}
                </div>
            </div>
        </details>`).join("") : `<div class="card"><p class="muted">Nie ma obecnie nowych projektów ustaw.</p></div>`;
}

async function loadGovSignedBills() {
    const box = $("govSignedList");
    if (!box) return;
    box.innerHTML = `<p class="muted">Ładowanie ustaw...</p>`;
    const { data, error } = await supabaseClient.from("government_bills").select("*").eq("status", "signed").order("signed_at", { ascending: false, nullsFirst: false });
    if (error) { box.innerHTML = `<p class="muted">${govEsc(error.message)}</p>`; return; }
    govSignedCache = data || [];
    const amendmentsResult = govSignedCache.length
        ? await supabaseClient.from("government_bill_amendments").select("*").in("bill_id", govSignedCache.map(b => b.id)).order("amendment_date", { ascending: false })
        : { data: [], error: null };
    if (amendmentsResult.error) console.warn(amendmentsResult.error);
    const amendments = amendmentsResult.data || [];
    const addBtn = $("govAddSignedBtn");
    if (addBtn) addBtn.classList.toggle("hidden", !isAdmin());
    box.innerHTML = govSignedCache.length ? govSignedCache.map(b => {
        const list = amendments.filter(a => String(a.bill_id) === String(b.id));
        const invalid = !!b.invalidated_at;
        return `<details class="gov-bill-card">
            <summary class="gov-bill-summary">
                <span class="gov-bill-heading">
                    <strong class="${invalid ? "gov-invalidated-text" : ""}">${govEsc(b.title)}</strong>
                    <span class="muted small">${govEsc(b.bill_number || "Ustawa")} · Podpisano: ${b.signed_at ? new Date(b.signed_at).toLocaleDateString("pl-PL") : "—"}${invalid ? " · Unieważniona" : ""}</span>
                </span>
                <span class="gov-bill-toggle" aria-hidden="true">⌄</span>
            </summary>
            <div class="gov-bill-body">
                <div class="${invalid ? "gov-invalidated-text" : ""}">
                    ${b.summary ? `<p class="gov-bill-lead">${govEsc(b.summary)}</p>` : ""}
                    <div class="gov-document-text">${govFormat(b.content)}</div>
                </div>
                ${invalid ? `<p class="gov-invalidated-note"><strong>Unieważniono:</strong> ${govEsc(b.invalidated_at)}${b.invalidation_reason ? ` · ${govEsc(b.invalidation_reason)}` : ""}</p>` : ""}
                ${list.length ? `<details class="gov-amendments"><summary>📑 Poprawki (${list.length})</summary>${list.map(a => `<div class="gov-amendment-item"><strong>${govEsc(a.title)}</strong><div class="muted small">${govEsc(a.amendment_date || "")}</div><div class="gov-document-text">${govFormat(a.content)}</div></div>`).join("")}</details>` : `<p class="muted small">Brak wpisanych poprawek.</p>`}
                ${isAdmin() ? `<div class="form-actions">
                    <button onclick="govStartBillEditor('signed_edit',${Number(b.id)})">✏️ Edytuj ustawę</button>
                    <button onclick="openGovAmendmentForm(${Number(b.id)})">➕ Dodaj poprawkę</button>
                    ${!invalid ? `<button class="danger" onclick="toggleGovInvalidateForm(${Number(b.id)})">⛔ Unieważnij</button>` : ""}
                </div>
                <div id="govInvalidateForm-${Number(b.id)}" class="hidden" style="margin-top:12px">
                    <label>Data unieważnienia</label><input id="govInvalidateDate-${Number(b.id)}" type="date" value="${govToday()}">
                    <label>Powód / podstawa (opcjonalnie)</label><textarea id="govInvalidateReason-${Number(b.id)}"></textarea>
                    <button class="danger" onclick="invalidateGovBill(${Number(b.id)})">Zatwierdź unieważnienie</button>
                </div>` : ""}
            </div>
        </details>`;
    }).join("") : `<div class="card"><p class="muted">Brak podpisanych ustaw. Administrator może dodać pierwszą ustawę.</p></div>`;
}

function toggleGovInvalidateForm(id) {
    const form = $(`govInvalidateForm-${id}`);
    if (form) form.classList.toggle("hidden");
}

async function invalidateGovBill(id) {
    if (!isAdmin()) return;
    const date = $(`govInvalidateDate-${id}`).value;
    const reason = $(`govInvalidateReason-${id}`).value.trim() || null;
    if (!date) return alert("Wpisz datę unieważnienia.");
    if (!confirm("Unieważnić ustawę? Jej treść zostanie zachowana i przekreślona.")) return;
    const { error } = await supabaseClient.from("government_bills").update({ invalidated_at: date, invalidation_reason: reason }).eq("id", id);
    if (error) return alert(error.message);
    await loadGovSignedBills();
}

function openGovAmendmentForm(billId) {
    if (!isAdmin()) return;
    govAmendmentBillId = billId;
    $("govAmendmentTitle").value = "";
    $("govAmendmentContent").value = "";
    $("govAmendmentDate").value = govToday();
    $("govAmendmentEditor").classList.remove("hidden");
    $("govAmendmentEditor").scrollIntoView({ behavior: "smooth", block: "center" });
}

async function saveGovAmendment() {
    if (!isAdmin() || !govAmendmentBillId) return;
    const title = $("govAmendmentTitle").value.trim();
    const content = $("govAmendmentContent").value.trim();
    const amendment_date = $("govAmendmentDate").value;
    if (!title || !content || !amendment_date) return alert("Uzupełnij tytuł, treść i datę poprawki.");
    const { error } = await supabaseClient.from("government_bill_amendments").insert({
        bill_id: govAmendmentBillId, title, content, amendment_date, created_by: currentUser.id
    });
    if (error) return alert(error.message);
    govAmendmentBillId = null;
    $("govAmendmentEditor").classList.add("hidden");
    await loadGovSignedBills();
}

async function startGovVote(billId) {
    if (!govCanManageVotes()) return alert("Tylko administrator lub marszałek może otworzyć głosowanie.");
    const { data: bill, error: billError } = await supabaseClient.from("government_bills").select("id,status").eq("id", billId).single();
    if (billError) return alert(billError.message);
    if (!bill || !["proposal", "rejected"].includes(bill.status)) return alert("Tę ustawę można skierować do głosowania tylko z propozycji lub archiwum odrzuconych.");
    const { data: existing } = await supabaseClient.from("government_votes").select("id").eq("bill_id", billId).eq("status", "open").maybeSingle();
    if (existing) return alert("Ta ustawa ma już otwarte głosowanie.");
    const { data: vote, error } = await supabaseClient.from("government_votes").insert({
        bill_id: billId, status: "open", opened_by: currentUser.id
    }).select("id").single();
    if (error) return alert(error.message);
    const { error: updateError } = await supabaseClient.from("government_bills").update({ status: "voting" }).eq("id", billId);
    if (updateError) {
        await supabaseClient.from("government_votes").delete().eq("id", vote.id);
        return alert(updateError.message);
    }
    alert("Głosowanie zostało otwarte.");
    govShowTab("votes");
}

async function restoreRejectedBillToVoting(billId) {
    if (!govCanManageVotes()) return;
    await startGovVote(billId);
}

function govStartRealtime() {
    if (govRealtimeChannel || !supabaseClient?.channel || !currentUser) return;
    govRealtimeChannel = supabaseClient
        .channel(`gov-live-${currentUser.id}`)
        .on("postgres_changes", { event: "*", schema: "public", table: "government_ballots" }, () => {
            if (!$("govSection-votes")?.classList.contains("hidden")) loadGovVotesAndEvents();
        })
        .on("postgres_changes", { event: "*", schema: "public", table: "government_votes" }, () => {
            if (!$("govSection-votes")?.classList.contains("hidden")) loadGovVotesAndEvents();
        })
        .subscribe(status => {
            if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
                console.warn("Nie udało się uruchomić aktualizacji głosowania na żywo:", status);
            }
        });
}

function govStopRealtime() {
    if (!govRealtimeChannel) return;
    const channel = govRealtimeChannel;
    govRealtimeChannel = null;
    supabaseClient.removeChannel(channel);
}

async function loadGovVotesAndEvents() {
    const voteBox = $("govLiveVotesList");
    const eventBox = $("govEventsList");
    if (!voteBox || !eventBox) return;
    voteBox.innerHTML = `<p class="muted">Ładowanie głosowań...</p>`;
    eventBox.innerHTML = `<p class="muted">Ładowanie terminarza...</p>`;
    await govLoadMyRoles();
    const { data: votes, error } = await supabaseClient.from("government_votes").select("*").eq("status", "open").order("opened_at", { ascending: false });
    if (error) voteBox.innerHTML = `<p class="muted">${govEsc(error.message)}</p>`;
    else if (!votes?.length) voteBox.innerHTML = `<div class="card"><p class="muted">Aktualnie nie trwa żadne głosowanie.</p></div>`;
    else {
        const billIds = [...new Set(votes.map(v => v.bill_id))];
        const { data: bills } = await supabaseClient.from("government_bills").select("*").in("id", billIds);
        const { data: ballots, error: ballotsError } = await supabaseClient.from("government_ballots").select("vote_id,user_id,choice").in("vote_id", votes.map(v => v.id));
        if (ballotsError) console.warn(ballotsError);
        voteBox.innerHTML = votes.map(v => {
            const bill = (bills || []).find(b => String(b.id) === String(v.bill_id));
            const set = (ballots || []).filter(b => String(b.vote_id) === String(v.id));
            const yes = set.filter(b => b.choice === "za").length;
            const no = set.filter(b => b.choice === "przeciw").length;
            const abstain = set.filter(b => b.choice === "wstrzymuje").length;
            const mine = set.find(b => b.user_id === currentUser.id);
            return `<div class="card" style="margin:12px 0">
                <div class="muted">Głosowanie otwarte · ${v.opened_at ? new Date(v.opened_at).toLocaleString("pl-PL") : ""}</div>
                <h3>${govEsc(bill?.bill_number || "Projekt ustawy")} — ${govEsc(bill?.title || "Ustawa")}</h3>
                ${bill?.summary ? `<p>${govEsc(bill.summary)}</p>` : ""}
                <div class="gov-vote-counts"><span>Za: <strong>${yes}</strong></span><span>Przeciw: <strong>${no}</strong></span><span>Wstrzymało się: <strong>${abstain}</strong></span></div>
                ${govCanVote() ? `<div class="form-actions"><button class="${mine?.choice === "za" ? "primary" : ""}" onclick="castGovVote(${Number(v.id)},'za')">👍 Za</button><button class="${mine?.choice === "przeciw" ? "primary" : ""}" onclick="castGovVote(${Number(v.id)},'przeciw')">👎 Przeciw</button><button class="${mine?.choice === "wstrzymuje" ? "primary" : ""}" onclick="castGovVote(${Number(v.id)},'wstrzymuje')">➖ Wstrzymuję się</button></div><p class="muted small">${mine ? "Twój głos został zapisany. Możesz go zmienić, dopóki głosowanie trwa." : "Możesz oddać jeden głos. Możesz go zmienić przed zamknięciem głosowania."}</p>` : `<p class="muted">Głosować mogą posłowie i marszałek.</p>`}
                ${govCanManageVotes() ? `<button class="danger" onclick="endGovVote(${Number(v.id)},${Number(v.bill_id)})">Zakończ głosowanie</button>` : ""}
            </div>`;
        }).join("");
    }

    const { data: events, error: eventError } = await supabaseClient.from("government_events").select("*").order("starts_at", { ascending: true });
    if (eventError) eventBox.innerHTML = `<p class="muted">${govEsc(eventError.message)}</p>`;
    else {
        govEventsCache = events || [];
        eventBox.innerHTML = govEventsCache.length ? govEventsCache.map(e => `<div class="card" style="margin:10px 0">
            <div class="muted">${govEsc(e.event_type)} · ${e.starts_at ? new Date(e.starts_at).toLocaleString("pl-PL") : ""}</div>
            <h3>${govEsc(e.title)}</h3>
            ${e.location ? `<p>📍 ${govEsc(e.location)}</p>` : ""}
            ${e.description ? `<p>${govEsc(e.description)}</p>` : ""}
            ${govCanManageVotes() ? `<div class="form-actions"><button onclick="editGovEvent(${Number(e.id)})">✏️ Edytuj</button><button class="danger" onclick="deleteGovEvent(${Number(e.id)})">Usuń</button></div>` : ""}
        </div>`).join("") : `<p class="muted">Brak wpisów w terminarzu.</p>`;
    }

    const voteTools = $("govVoteAdminTools");
    if (voteTools) voteTools.classList.toggle("hidden", !govCanManageVotes());
}

async function castGovVote(voteId, choice) {
    if (!govCanVote()) return;
    const { error } = await supabaseClient.from("government_ballots").upsert({
        vote_id: voteId, user_id: currentUser.id, choice, updated_at: new Date().toISOString()
    }, { onConflict: "vote_id,user_id" });
    if (error) return alert(error.message);
    await loadGovVotesAndEvents();
}

async function endGovVote(voteId, billId) {
    if (!govCanManageVotes() || !confirm("Zakończyć głosowanie i rozstrzygnąć ustawę?")) return;
    const { data: ballots, error } = await supabaseClient.from("government_ballots").select("choice").eq("vote_id", voteId);
    if (error) return alert(error.message);
    const yes = (ballots || []).filter(b => b.choice === "za").length;
    const no = (ballots || []).filter(b => b.choice === "przeciw").length;
    const abstain = (ballots || []).filter(b => b.choice === "wstrzymuje").length;
    const passed = yes > no; // Wstrzymujące się nie zwiększają liczby głosów ani za, ani przeciw.
    const result = passed ? "passed" : "rejected";
    const { error: voteError } = await supabaseClient.from("government_votes").update({
        status: "closed", result, closed_by: currentUser.id, closed_at: new Date().toISOString(),
        votes_for: yes, votes_against: no, votes_abstain: abstain
    }).eq("id", voteId);
    if (voteError) return alert(voteError.message);
    const { error: billError } = await supabaseClient.from("government_bills").update({
        status: passed ? "signed" : "rejected",
        signed_at: passed ? new Date().toISOString() : null
    }).eq("id", billId);
    if (billError) return alert("Głosowanie zamknięte, ale nie udało się przenieść ustawy: " + billError.message);
    alert(passed ? `Ustawa przyjęta (${yes} za, ${no} przeciw, ${abstain} wstrzymujących). Trafiła do ustaw podpisanych.` : `Ustawa odrzucona (${yes} za, ${no} przeciw, ${abstain} wstrzymujących). Trafiła do archiwum odrzuconych.`);
    govShowTab(passed ? "signed" : "archive");
}

function editGovEvent(id) {
    if (!govCanManageVotes()) return;
    const event = govEventsCache.find(e => String(e.id) === String(id));
    if (!event) return;
    govEditingEventId = id;
    const date = new Date(event.starts_at);
    const localDate = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
    $("govEventType").value = event.event_type || "Posiedzenie Sejmu";
    $("govEventDate").value = localDate.toISOString().slice(0, 10);
    $("govEventTime").value = localDate.toISOString().slice(11, 16);
    $("govEventTitle").value = event.title || "";
    $("govEventLocation").value = event.location || "";
    $("govEventDescription").value = event.description || "";
    $("govEventSaveButton").textContent = "💾 Zapisz zmiany";
    $("govEventCancelButton").classList.remove("hidden");
    $("govEventSaveButton").scrollIntoView({ behavior: "smooth", block: "center" });
}

function cancelGovEventEdit() {
    govEditingEventId = null;
    $("govEventDate").value = "";
    $("govEventTime").value = "";
    $("govEventTitle").value = "";
    $("govEventLocation").value = "";
    $("govEventDescription").value = "";
    $("govEventSaveButton").textContent = "➕ Dodaj termin";
    $("govEventCancelButton").classList.add("hidden");
}

async function saveGovEvent() {
    if (!govCanManageVotes()) return;
    const date = $("govEventDate").value;
    const time = $("govEventTime").value;
    const title = $("govEventTitle").value.trim();
    if (!date || !time || !title) return alert("Wpisz datę, godzinę i nazwę wydarzenia.");
    const starts = new Date(`${date}T${time}`);
    const payload = {
        title,
        event_type: $("govEventType").value,
        starts_at: starts.toISOString(),
        location: $("govEventLocation").value.trim() || null,
        description: $("govEventDescription").value.trim() || null,
        created_by: currentUser.id
    };
    const result = govEditingEventId
        ? await supabaseClient.from("government_events").update(payload).eq("id", govEditingEventId)
        : await supabaseClient.from("government_events").insert(payload);
    if (result.error) return alert(result.error.message);
    cancelGovEventEdit();
    await loadGovVotesAndEvents();
}

async function deleteGovEvent(id) {
    if (!govCanManageVotes() || !confirm("Usunąć ten termin?")) return;
    const { error } = await supabaseClient.from("government_events").delete().eq("id", id);
    if (error) return alert(error.message);
    await loadGovVotesAndEvents();
}

async function loadGovRejectedBills() {
    const box = $("govRejectedList");
    if (!box) return;
    box.innerHTML = `<p class="muted">Ładowanie archiwum...</p>`;
    const { data, error } = await supabaseClient.from("government_bills").select("*").eq("status", "rejected").order("updated_at", { ascending: false });
    if (error) { box.innerHTML = `<p class="muted">${govEsc(error.message)}</p>`; return; }
    box.innerHTML = (data || []).length ? data.map(b => `<details class="gov-bill-card">
        <summary class="gov-bill-summary">
            <span class="gov-bill-heading">
                <strong>${govEsc(b.title)}</strong>
                <span class="muted small">${govEsc(b.bill_number || "Odrzucony projekt")} · ${govEsc(b.proposer_name || "")}${b.updated_at ? " · " + new Date(b.updated_at).toLocaleDateString("pl-PL") : ""}</span>
            </span>
            <span class="gov-bill-toggle" aria-hidden="true">⌄</span>
        </summary>
        <div class="gov-bill-body">
            ${b.summary ? `<p class="gov-bill-lead">${govEsc(b.summary)}</p>` : ""}
            <div class="gov-document-text">${govFormat(b.content)}</div>
            ${govCanManageVotes() ? `<button class="primary" onclick="restoreRejectedBillToVoting(${Number(b.id)})">↩️ Przywróć do głosowania</button>` : ""}
        </div>
    </details>`).join("") : `<div class="card"><p class="muted">Archiwum odrzuconych ustaw jest puste.</p></div>`;
}

// Register the page in the existing navigation list without replacing it.
if (Array.isArray(pages) && !pages.includes("governmentPage")) pages.push("governmentPage");
