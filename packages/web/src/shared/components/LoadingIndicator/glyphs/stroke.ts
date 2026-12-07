/** The one stroke every glyph shares: project lucide icons use a 1.75 round stroke (see strokeWidth={1.75} call sites). */
export const STROKE = {
    stroke: "currentColor",
    strokeLinecap: "round",
    strokeLinejoin: "round",
    strokeWidth: 1.75,
} as const;

/**
 * Opacity of the resting track under a moving beam. The beam is invisible on a
 * full-strength track, so only loading glyphs with a beam use it.
 */
export const TRACK_OPACITY = 0.3;
