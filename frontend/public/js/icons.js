/* Inline icons. Stroke icons, currentColor, no emoji. */
(function () {
  const p = (body) =>
    `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
  const paths = {
    search: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/>',
    heart: '<path d="M12 20s-7-4.4-7-9a4 4 0 0 1 7-2 4 4 0 0 1 7 2c0 4.6-7 9-7 9z"/>',
    flame: '<path d="M12 3s6 4 6 9a6 6 0 0 1-12 0c0-2 1.2-3.5 2-4.5C9 9 10 10 10 12c1.5-1 2-3 2-9z"/>',
    bookmark: '<path d="M7 4h10a1 1 0 0 1 1 1v15l-6-3-6 3V5a1 1 0 0 1 1-1z"/>',
    share: '<circle cx="6" cy="12" r="2"/><circle cx="17" cy="7" r="2"/><circle cx="17" cy="17" r="2"/><path d="M8 11l7-3M8 13l7 3"/>',
    send: '<path d="M4 12l16-8-6 16-2-6-8-2z"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M19.1 4.9l-1.4 1.4M6.3 17.7l-1.4 1.4"/>',
    moon: '<path d="M20 14.5A8 8 0 1 1 9.5 4 6.5 6.5 0 0 0 20 14.5z"/>',
    close: '<path d="M6 6l12 12M18 6L6 18"/>',
    chevron: '<path d="M9 6l6 6-6 6"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    bell: '<path d="M6 16V11a6 6 0 1 1 12 0v5l1.5 2h-15L6 16z"/><path d="M10 19a2 2 0 0 0 4 0"/>',
    user: '<circle cx="12" cy="8" r="3"/><path d="M5 19c1.5-3 3.8-4.5 7-4.5S17.5 16 19 19"/>',
    home: '<path d="M4 11l8-7 8 7v8a1 1 0 0 1-1 1h-5v-6H10v6H5a1 1 0 0 1-1-1v-8z"/>',
    chat: '<path d="M5 6h14v9H8l-3 3V6z"/>',
    grid: '<rect x="4" y="4" width="6" height="6" rx="1"/><rect x="14" y="4" width="6" height="6" rx="1"/><rect x="4" y="14" width="6" height="6" rx="1"/><rect x="14" y="14" width="6" height="6" rx="1"/>',
    tag: '<path d="M4 12V5h7l9 9-7 7-9-9z"/><circle cx="9" cy="9" r="1"/>',
    chip: '<rect x="7" y="7" width="10" height="10" rx="2"/><path d="M9 3v4M12 3v4M15 3v4M9 17v4M12 17v4M15 17v4M3 9h4M3 12h4M3 15h4M17 9h4M17 12h4M17 15h4"/>',
    phone: '<rect x="8" y="3" width="8" height="18" rx="2"/><path d="M11 18h2"/>',
    tablet: '<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M11 18h2"/>',
    shirt: '<path d="M8 6l4 2 4-2 3 3-2 2v9H7V11L5 9l3-3z"/>',
    audio: '<path d="M4 13a8 8 0 0 1 16 0"/><rect x="3" y="13" width="4" height="7" rx="1"/><rect x="17" y="13" width="4" height="7" rx="1"/>',
    tv: '<rect x="3" y="6" width="18" height="12" rx="2"/><path d="M8 21h8"/>',
    cable: '<path d="M8 8a4 4 0 0 1 8 0v3H8V8zM12 11v4M9 18h6"/>',
    laptop: '<rect x="4" y="5" width="16" height="10" rx="1"/><path d="M2 18h20"/>',
    game: '<rect x="3" y="8" width="18" height="8" rx="4"/><path d="M8 12h3M9.5 10.5v3M16 11h.01M18 13h.01"/>',
    baby: '<circle cx="12" cy="8" r="3"/><path d="M6 20c.6-3 2.8-5 6-5s5.4 2 6 5"/>',
    toy: '<circle cx="8" cy="15" r="3"/><circle cx="16" cy="9" r="3"/><path d="M10.5 13.5l3-3"/>',
    sport: '<circle cx="12" cy="12" r="8"/><path d="M12 4c2 2.5 2 13 0 16M4 12h16"/>',
    car: '<path d="M4 16v-3l2-5h12l2 5v3"/><circle cx="7" cy="16" r="1.5"/><circle cx="17" cy="16" r="1.5"/>',
    grocery: '<path d="M6 8h14l-1.5 9h-11z"/><path d="M6 8L5 5H3"/><path d="M9 20a1 1 0 1 0 0.01 0M16 20a1 1 0 1 0 0.01 0"/>',
    book: '<path d="M5 5h10a3 3 0 0 1 3 3v11H8a3 3 0 0 0-3 3V5z"/><path d="M5 19a3 3 0 0 1 3-3h10"/>',
    kettle: '<path d="M8 9h7v6a4 4 0 0 1-4 4H9a3 3 0 0 1-3-3V11"/><path d="M15 10h2a2 2 0 0 1 0 4h-2M8 6h6"/>',
    beauty: '<path d="M10 3h4v5a2 2 0 0 1-4 0V3z"/><path d="M9 8h6l1 12H8L9 8z"/>',
    shoe: '<path d="M3 15c4-1 6-5 8-5h6l2 3v2H3v-0z"/><path d="M3 15v2h18"/>',
    heartline: '<path d="M4 12h4l2-4 3 8 2-4h5"/>',
    watch: '<circle cx="12" cy="12" r="5"/><path d="M9 5l1-2h4l1 2M9 19l1 2h4l1-2"/>',
    check: '<path d="M5 12l5 5L20 7"/>',
  };
  window.icon = function (name) {
    return p(paths[name] || paths.tag);
  };
})();
