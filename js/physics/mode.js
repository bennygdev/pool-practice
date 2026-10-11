// Which physics the table runs while the rework is in progress: 'classic'
// (the model as of commit 9bd790d) or 'cloth' (real cloth friction and cue
// spin). X switches between them so the two can be compared by feel.
export const physics = { mode: 'classic' };

export const isCloth = () => physics.mode === 'cloth';
