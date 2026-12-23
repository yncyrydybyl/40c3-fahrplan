<script lang="ts">
    const VERSION = __APP_VERSION__;
    import type { Controller, View } from "./controller.svelte";
    import { formatter, matches, overlaps, type Talk } from "./schedule";
    import TalkRow from "./TalkRow.svelte";

    let { c }: { c: Controller } = $props();

    $effect(() => {
        document.documentElement.dataset.theme = c.theme;
    });

    const s = $derived(c.schedule);
    const f = $derived(formatter(s?.timeZone ?? "Europe/Berlin"));

    const tabs: { id: View; label: string }[] = [
        { id: "now", label: "Now" },
        { id: "day", label: "Schedule" },
        { id: "mine", label: "My picks" },
        { id: "room", label: "Room" },
    ];

    // ------------------------------------------------------------ now & next
    const started = $derived(!!s && c.now >= s.days[0]?.start);
    const ended = $derived(!!s && c.now >= (s.days[s.days.length - 1]?.end ?? Infinity));
    const nowRooms = $derived.by(() => {
        if (!s) return [];
        return s.rooms
            .map((r) => {
                const talks = s.talks.filter((t) => t.room === r.name);
                return {
                    room: r,
                    current: talks.find((t) => c.now >= t.start && c.now < t.end),
                    next: talks.find((t) => t.start >= c.now),
                };
            })
            .filter((r) => r.current || r.next);
    });
    const nextMine = $derived(c.myTalks.filter((t) => t.end > c.now).slice(0, 3));
    const countdown = $derived.by(() => {
        if (!s || started) return "";
        const ms = s.days[0].start - c.now;
        const d = Math.floor(ms / 86_400_000);
        const h = Math.floor((ms % 86_400_000) / 3_600_000);
        return d > 0 ? `${d} day${d === 1 ? "" : "s"}, ${h} h` : `${h} h ${Math.floor((ms % 3_600_000) / 60_000)} min`;
    });

    // ------------------------------------------------------------ schedule
    const dayTalks = $derived.by(() => {
        if (!s) return [];
        const searching = c.query.trim() !== "";
        return s.talks.filter(
            (t) =>
                (searching || t.day === c.day) &&
                (!c.track || t.track === c.track) &&
                (!c.onlyPicked || (c.byTalk.get(t.id)?.length ?? 0) > 0 || c.mine.has(t.id)) &&
                matches(t, c.query),
        );
    });
    function groupByStart(talks: Talk[]): [string, Talk[]][] {
        const m = new Map<string, Talk[]>();
        for (const t of talks) {
            const k = c.query.trim() ? `${f.day(t.start)} ${f.time(t.start)}` : f.time(t.start);
            m.set(k, [...(m.get(k) ?? []), t]);
        }
        return [...m];
    }

    // ------------------------------------------------------------ mine
    const mineByDay = $derived.by(() => {
        const m = new Map<number, Talk[]>();
        for (const t of c.myTalks) m.set(t.day, [...(m.get(t.day) ?? []), t]);
        return [...m].sort((a, b) => a[0] - b[0]);
    });
    const clashes = $derived.by(() => {
        const set = new Set<string>();
        const ts = c.myTalks;
        for (let i = 0; i < ts.length; i++) for (let j = i + 1; j < ts.length && ts[j].start < ts[i].end; j++) if (overlaps(ts[i], ts[j])) set.add(ts[i].id).add(ts[j].id);
        return set;
    });

    // ------------------------------------------------------------ room
    const others = $derived(c.people.filter((p) => p.user !== c.me));
    const popular = $derived.by(() => {
        if (!s) return [];
        const list = [...c.byTalk]
            .map(([id, users]) => ({ t: s.byId.get(id), n: users.filter((u) => u !== c.me || c.share).length }))
            .filter((x): x is { t: Talk; n: number } => !!x.t && x.n > 0 && x.t.end > c.now - (ended ? Infinity : 0));
        return list.sort((a, b) => b.n - a.n || a.t.start - b.t.start).slice(0, 40);
    });
    const personTalks = $derived.by(() => {
        if (!s || !c.person) return [];
        const p = c.people.find((x) => x.user === c.person);
        return p ? [...p.talks].map((id) => s.byId.get(id)).filter((t): t is Talk => !!t).sort((a, b) => a.start - b.start) : [];
    });
    const together = $derived(personTalks.filter((t) => c.mine.has(t.id)).length);
</script>

<main>
    <header>
        <div class="brand">
            <img class="logo" src="./40c3-logo.svg" alt="" width="22" height="29" />
            <h1>{s ? s.acronym.toUpperCase() : "40C3"} Fahrplan</h1>
            <span class="muted small">unofficial · times in CET</span>
        </div>
        <nav aria-label="Views">
            {#each tabs as tab (tab.id)}
                <button class="tab" aria-current={c.view === tab.id ? "page" : undefined} onclick={() => c.setView(tab.id)}>
                    {tab.label}
                    {#if tab.id === "mine" && c.mine.size}<span class="count">{c.mine.size}</span>{/if}
                    {#if tab.id === "room" && others.length}<span class="count">{others.length}</span>{/if}
                </button>
            {/each}
        </nav>
    </header>

    {#if c.error}<p class="banner err" role="alert">{c.error}</p>{/if}
    {#if c.notice}<p class="banner ok" role="status">{c.notice} {#if c.lastSetup}<button class="link" onclick={() => c.undoSetup()}>Undo</button> · {/if}<button class="link" onclick={() => ((c.notice = ""), (c.lastSetup = null))}>OK</button></p>{/if}
    {#if c.confirmingSetup}
        {@const p = c.setupPreview}
        <section class="confirm stack" aria-labelledby="setup-title">
            <h2 id="setup-title">Set up room: what changes</h2>
            <p>One room permission, and nothing else:</p>
            <table>
                <tbody>
                    <tr><th scope="row">Event type</th><td><code>{p.type}</code> (this widget's picks)</td></tr>
                    <tr><th scope="row">Needed to send it</th><td>level {p.eventNow === p.stateNow ? p.eventNow : `${p.eventNow} (message) / ${p.stateNow} (state)`} → <b>level {p.after}</b> (members' default)</td></tr>
                </tbody>
            </table>
            <p><b>Members can then</b> share their picks: each person's list as one room-state entry under their own user id, which nobody else can overwrite, plus list updates in the timeline. A list holds only talk ids; room state is not encrypted.</p>
            <p><b>Unchanged:</b> chat, reactions, invites, widgets, room settings and everyone's power levels.</p>
            <p class="muted small">Your client asks once more whether the widget may change the room's permissions. Afterwards you can undo it here, or by hand: <code>/devtools</code> → Explore room state → <code>m.room.power_levels</code> → remove the <code>{p.type}</code> line.</p>
            <div class="row">
                <button class="ghost primary" onclick={() => c.setUpRoom()}>Change this permission</button>
                <button class="ghost" onclick={() => (c.confirmingSetup = false)}>Cancel</button>
            </div>
        </section>
    {/if}
    {#if c.phase === "local"}
        <p class="banner">The room is not shared with this widget, so your stars stay in this browser.</p>
    {:else if c.phase === "ready" && c.canSend && !c.roomLetsMeShare}
        <p class="banner" role="status">
            This room is moderated: it does not let you share picks yet, so your stars stay in this browser.
            {#if c.canSetUp}
                <button class="link" onclick={() => (c.confirmingSetup = true)}>Set up room</button> lets members share them (changes one room permission; chat stays as it is).
            {:else}
                A room admin can press “Set up room” here to let members share them.
                {#if c.canPost && c.roomLetsMePost}Meanwhile, <b>Post my picks</b> (My picks) puts your list into the chat.{:else}Or open the widget in a room where you can post: your stars come along.{/if}
            {/if}
        </p>
    {/if}

    {#if c.view === "about"}
        <section class="about stack" aria-labelledby="about-title">
            <h2 id="about-title">About</h2>
            <p>
                The schedule of the 40th Chaos Communication Congress (27–30 December 2026) inside your Matrix room. Star the
                talks you want to see, see what the others in the room starred, and go together.
            </p>
            <ul class="features">
                <li><b>Now</b>: per stage the running talk with a progress bar and the next one; your next picks on top.</li>
                <li><b>Schedule</b>: one day at a time; search titles, speakers and rooms; filter by track or by what the room starred.</li>
                <li><b>My picks</b>: your stars by day with clashes marked; share them with the room or post them to the chat.</li>
                <li><b>Room</b>: what is popular here, and each person's list with the talks you have in common.</li>
            </ul>
            <p>
                No server of its own, no account, no tracking: your stars live in this browser, and shared lists are Matrix
                events in this room. The schedule comes from the CCC's Fahrplan every 15 minutes, with a built-in copy for
                when the network is gone.
            </p>
            <p class="muted small">
                Unofficial · version {VERSION} · <a href="https://github.com/yncyrydybyl/40c3-fahrplan" target="_blank" rel="noopener noreferrer">source and documentation</a>
                · design after the <a href="https://events.ccc.de/congress/2026/infos/styleguide/" target="_blank" rel="noopener noreferrer">40C3 styleguide</a>
                · AGPL-3.0-or-later
            </p>
            <p><button class="ghost" onclick={() => c.setView("now")}>Back to the Fahrplan</button></p>
        </section>
    {:else if !s}
        <p class="center muted">Loading the Fahrplan…</p>
    {:else if c.view === "now"}
        <section class="stack">
            {#if !started}
                <div class="hero">
                    <p class="big">{s.title}</p>
                    <p class="muted">Starts {f.day(s.days[0].start)}, in {countdown}. Star talks in <button class="link" onclick={() => c.setView("day")}>Schedule</button>, and see what the room picked in <button class="link" onclick={() => c.setView("room")}>Room</button>.</p>
                </div>
            {:else if ended}
                <div class="hero"><p class="big">That was {s.acronym.toUpperCase()}.</p><p class="muted">Recordings land on media.ccc.de.</p></div>
            {/if}
            {#if nextMine.length}
                <h2>Your next picks</h2>
                <ul class="list">{#each nextMine as t (t.id)}<TalkRow {c} {t} showDay={!started || t.day !== nextMine[0].day} />{/each}</ul>
            {/if}
            {#if started && !ended}
                {#each nowRooms as r (r.room.name)}
                    <div class="roomblock">
                        <h2>{r.room.name} {#if r.room.where}<span class="muted small">{r.room.where}</span>{/if}</h2>
                        <ul class="list">
                            {#if r.current}<TalkRow {c} t={r.current} />{/if}
                            {#if r.next}<TalkRow {c} t={r.next} showDay={r.next.day !== s.talks.find((t) => t.end > c.now)?.day} />{/if}
                        </ul>
                    </div>
                {/each}
            {/if}
        </section>
    {:else if c.view === "day"}
        <section class="stack">
            <div class="row">
                <div class="days" role="tablist" aria-label="Day">
                    {#each s.days as d (d.index)}
                        <button role="tab" aria-selected={c.day === d.index && !c.query.trim()} class="chip" onclick={() => ((c.day = d.index), (c.query = ""))}>
                            Day {d.index} <span class="muted small">{f.day(d.start).split(" ")[0]}</span>
                        </button>
                    {/each}
                </div>
            </div>
            <div class="row filters">
                <input class="grow" type="search" placeholder="Search talks, speakers, rooms" aria-label="Search" bind:value={c.query} />
                <select aria-label="Track" bind:value={c.track}>
                    <option value="">All tracks</option>
                    {#each [...s.tracks.keys()] as tr (tr)}<option value={tr}>{tr}</option>{/each}
                </select>
                <label class="small"><input type="checkbox" bind:checked={c.onlyPicked} /> starred in this room</label>
            </div>
            {#if !dayTalks.length}
                <p class="muted">Nothing matches.</p>
            {/if}
            {#each groupByStart(dayTalks) as [time, talks] (time)}
                <h3 class="slot">{time}</h3>
                <ul class="list">{#each talks as t (t.id)}<TalkRow {c} {t} />{/each}</ul>
            {/each}
        </section>
    {:else if c.view === "mine"}
        <section class="stack">
            <div class="row between">
                <label class="toggle">
                    <input type="checkbox" checked={c.share} onchange={(e) => c.setShare(e.currentTarget.checked)} disabled={c.phase === "local"} />
                    Share my picks with the room
                </label>
                <span class="muted small" aria-live="polite">
                    {#if c.phase === "local"}only in this browser{:else if c.publishing}saving…{:else if c.pending}not shared yet{:else if c.share}shared{:else}private{/if}
                </span>
            </div>
            {#if !c.myTalks.length}
                <p class="center muted">No favourites yet. Tap ☆ on a talk in <button class="link" onclick={() => c.setView("day")}>Schedule</button>.</p>
            {:else}
                {#if clashes.size}<p class="small warn">{clashes.size} of your picks overlap.</p>{/if}
                {#each mineByDay as [day, talks] (day)}
                    <h2>Day {day} <span class="muted small">{f.day(talks[0].start)}</span></h2>
                    <ul class="list">{#each talks as t (t.id)}<TalkRow {c} {t} clash={clashes.has(t.id)} />{/each}</ul>
                {/each}
                {#if (c.canPost && c.roomLetsMePost) || c.phase === "demo"}
                    <div class="row end"><button class="ghost" onclick={() => c.postPicks()}>Post my picks to the chat</button></div>
                {/if}
            {/if}
            {#if c.gone}<p class="muted small">{c.gone} starred talk{c.gone === 1 ? " is" : "s are"} no longer in the Fahrplan.</p>{/if}
        </section>
    {:else}
        <section class="stack">
            {#if !c.canReadRoom}
                <p class="center muted">This widget may not read the room, so it cannot show what others picked.</p>
            {:else}
                {#if c.history === "reading"}<p class="muted small" aria-live="polite">Reading older picks from the room's history…</p>{/if}
                {#if c.phase === "ready" && !c.membersCanWriteState}
                    <div class="banner">
                        {#if c.protocol === "msc4412"}
                            Members' picks are found by reading back through the room's history.
                        {:else}
                            Members' picks stay visible only while they are recent in the room.
                        {/if}
                        {#if c.canSetUp}
                            <button class="link" onclick={() => (c.confirmingSetup = true)}>Set up room</button> keeps everyone's picks as room state instead (changes one room permission).
                        {:else}
                            A room admin can keep them as room state with “Set up room” here.
                        {/if}
                    </div>
                {/if}
                {#if !others.length}
                    <p class="center muted">Nobody else in this room has shared picks yet. Yours: {c.share ? `${c.mine.size} shared` : "private"}.</p>
                {:else}
                    <div class="people" role="group" aria-label="People">
                        <button class="chip" aria-pressed={!c.person} onclick={() => (c.person = null)}>Everyone</button>
                        {#each others as p (p.user)}
                            <button class="chip" aria-pressed={c.person === p.user} onclick={() => (c.person = c.person === p.user ? null : p.user)}>
                                {c.displayName(p.user)} <span class="count">{p.talks.size}</span>
                            </button>
                        {/each}
                    </div>
                    {#if c.person}
                        <h2>{c.displayName(c.person)}'s picks {#if together}<span class="muted small">· {together} in common with yours</span>{/if}</h2>
                        <ul class="list">{#each personTalks as t (t.id)}<TalkRow {c} {t} showDay />{/each}</ul>
                    {:else}
                        <h2>Popular in this room</h2>
                        <ul class="list">{#each popular as { t } (t.id)}<TalkRow {c} {t} showDay />{/each}</ul>
                    {/if}
                {/if}
            {/if}
        </section>
    {/if}

    <footer class="muted small">
        {#if c.loadError}<span class="warn">{c.loadError}</span>{:else}{c.live ? "Live" : "Built-in"} Fahrplan{#if c.fetchedAt && s}, updated {f.time(c.fetchedAt)}{/if}{/if}
        · <button class="link" onclick={() => c.refresh()} disabled={c.refreshing}>{c.refreshing ? "Reloading…" : "Reload"}</button>
        · data: <a href="https://fahrplan.events.ccc.de/congress/2026/fahrplan/" target="_blank" rel="noopener noreferrer">fahrplan.events.ccc.de</a>
        · <button class="link" onclick={() => c.setView("about")}>About</button>
        {#if c.phase === "demo"} · demo, not in a room{:else if c.protocol === "msc4412"} · widget API: MSC4412{:else if c.protocol === "legacy"} · widget API: legacy{/if}
    </footer>
</main>
