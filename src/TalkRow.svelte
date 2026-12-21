<script lang="ts">
    import type { Controller } from "./controller.svelte";
    import { formatter, type Talk } from "./schedule";

    let { c, t, showDay = false, clash = false }: { c: Controller; t: Talk; showDay?: boolean; clash?: boolean } = $props();

    const f = $derived(formatter(c.schedule?.timeZone ?? "Europe/Berlin"));
    const color = $derived((t.track && c.schedule?.tracks.get(t.track)) || "var(--line)");
    const mine = $derived(c.mine.has(t.id));
    const who = $derived((c.byTalk.get(t.id) ?? []).filter((u) => u !== c.me || c.share));
    const others = $derived(who.filter((u) => u !== c.me));
    const running = $derived(c.now >= t.start && c.now < t.end);
    const over = $derived(c.now >= t.end);
    const expanded = $derived(c.open === t.id);
    const progress = $derived(running ? Math.round(((c.now - t.start) / (t.end - t.start)) * 100) : 0);

    function initials(u: string): string {
        const n = c.displayName(u);
        return (n.match(/[\p{L}\p{N}]/u)?.[0] ?? "?").toUpperCase();
    }
    // Avatar colours from the 40C3 subcolours (all readable with dark ink).
    const PAINT = ["var(--c1)", "var(--c2)", "var(--c3)", "var(--c4)", "var(--c5)", "var(--c6)", "var(--c7)", "var(--c8)", "var(--c10)"];
    function paint(u: string): string {
        let h = 0;
        for (const ch of u) h = (h * 31 + ch.charCodeAt(0)) % 9973;
        return PAINT[h % PAINT.length];
    }
    const whoLabel = $derived(
        others.length === 0
            ? ""
            : `${others.slice(0, 3).map((u) => c.displayName(u)).join(", ")}${others.length > 3 ? ` and ${others.length - 3} more` : ""} starred this`,
    );
</script>

<li class="talk" class:mine class:over class:running style:--track={color}>
    <button class="star" aria-pressed={mine} aria-label={mine ? `Remove ${t.title} from favourites` : `Add ${t.title} to favourites`} onclick={() => c.toggle(t.id)}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.8l2.8 5.9 6.4.8-4.7 4.4 1.2 6.4L12 17.2l-5.7 3.1 1.2-6.4L2.8 9.5l6.4-.8z" /></svg>
    </button>
    <div class="body">
        <button class="title" aria-expanded={expanded} onclick={() => (c.open = expanded ? null : t.id)}>
            <span class="when">
                {#if showDay}<span class="day">{f.day(t.start)}</span>{/if}
                {f.time(t.start)}–{f.time(t.end)}
            </span>
            <span class="name">{t.title}</span>
        </button>
        <div class="meta">
            <span class="room">{t.room}</span>
            {#if t.track}<span class="track"><i></i>{t.track}</span>{/if}
            {#if t.language}<span class="lang">{t.language.toUpperCase()}</span>{/if}
            {#if t.speakers.length}<span class="speakers">{t.speakers.join(", ")}</span>{/if}
            {#if clash}<span class="clash" title="Overlaps with another of your picks">overlaps</span>{/if}
        </div>
        {#if running}
            <div class="bar" role="progressbar" aria-label="Elapsed" aria-valuenow={progress} aria-valuemin="0" aria-valuemax="100"><span style:width="{progress}%"></span></div>
        {/if}
        {#if expanded}
            <div class="detail">
                {#if t.subtitle}<p class="subtitle">{t.subtitle}</p>{/if}
                {#if t.abstract}<p class="abstract">{t.abstract}</p>{/if}
                {#if t.description && t.description !== t.abstract}<p class="description">{t.description}</p>{/if}
                <p class="muted small">
                    {t.type ?? "Event"}{t.noRecord ? " · not recorded" : ""}
                    {#if t.url} · <a href={t.url} target="_blank" rel="noopener noreferrer">Open in the Hub ↗</a>{/if}
                </p>
                {#if others.length}
                    <p class="small">⭐ {others.map((u) => c.displayName(u)).join(", ")}</p>
                {/if}
            </div>
        {/if}
    </div>
    {#if others.length}
        <div class="who" title={whoLabel} aria-label={whoLabel}>
            {#each others.slice(0, 3) as u (u)}
                <span class="dot" style:--p={paint(u)}>{initials(u)}</span>
            {/each}
            {#if others.length > 3}<span class="more">+{others.length - 3}</span>{/if}
        </div>
    {/if}
</li>

<style>
    .talk {
        display: grid;
        grid-template-columns: auto 1fr auto;
        gap: 4px 8px;
        align-items: start;
        padding: 8px 10px 8px 8px;
        border-left: 4px solid var(--track);
        background: var(--surface);
        border: 1px solid var(--line);
        border-left: 4px solid var(--track);
    }
    .talk.over { opacity: 0.6; }
    .talk.mine { background: var(--star-soft); border-color: var(--frame); border-left-color: var(--track); }
    .star {
        border: 0;
        background: none;
        padding: 2px;
        width: 30px;
        height: 30px;
    }
    .star svg { width: 22px; height: 22px; fill: none; stroke: var(--muted); stroke-width: 1.8; stroke-linejoin: round; }
    .star[aria-pressed="true"] svg { fill: var(--star); stroke: var(--star-stroke); }
    .star:hover { background: var(--line); }
    .body { min-width: 0; }
    .title {
        display: flex;
        flex-direction: column;
        align-items: flex-start;
        border: 0;
        background: none;
        padding: 0;
        text-align: left;
        width: 100%;
    }
    .when { font-variant-numeric: tabular-nums; color: var(--muted); font-size: 0.8rem; }
    .day { margin-right: 4px; }
    .name { font-weight: 700; line-height: 1.35; }
    .title:hover .name { text-decoration: underline; }
    .meta { display: flex; flex-wrap: wrap; gap: 2px 10px; font-size: 0.78rem; color: var(--muted); margin-top: 2px; }
    .room { font-weight: 700; color: var(--ink); }
    .track i { display: inline-block; width: 8px; height: 8px; background: var(--track); margin-right: 4px; }
    .speakers { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 100%; }
    .clash { color: var(--warn); font-weight: 600; }
    .bar { height: 6px; border: 1px solid var(--frame); margin-top: 6px; overflow: hidden; }
    .bar span { display: block; height: 100%; background: var(--c0); }
    .detail { margin-top: 8px; display: flex; flex-direction: column; gap: 6px; }
    .subtitle { font-style: italic; }
    .abstract { font-weight: 700; }
    .description { white-space: pre-line; color: var(--ink); }
    .detail a { color: var(--accent); }
    .who { display: flex; align-items: center; padding-top: 4px; }
    .dot {
        width: 22px;
        height: 22px;
        display: grid;
        place-items: center;
        font-size: 0.7rem;
        font-weight: 700;
        color: var(--cB);
        background: var(--p);
        border: 2px solid var(--surface);
        margin-left: -6px;
    }
    .more { font-size: 0.75rem; color: var(--muted); margin-left: 3px; }
</style>
