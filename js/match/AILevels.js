// The AI's difficulty levels: how faithfully each executes the shot it
// picks, and how well it picks.
//   aimErrDeg     σ of the aim error on the cue ball's line. Small values go a
//                 long way: the object ball's error is ~d/2R times larger
//                 (~16× over a 0.9 m gap).
//   eyeErr        σ of how far off it judges where to hit the object ball on
//                 a pot, as a share of the ball's width for every metre the
//                 object ball has to travel to its pocket (easy and medium
//                 only; ShotOdds.eyeShare). The aim error above is the
//                 stroke; this is the eye. A near pocket is easy to line up,
//                 a far one isn't. What a player judges is how much of the
//                 object ball the cue ball covers (1 − sin cut, Dr. Dave),
//                 and on a thin cut that barely changes with the angle, so
//                 the same misjudgement sends a thin cut much further off
//                 line. Unlike the stroke's error it doesn't shrink with the
//                 cue ball close, so a long pot stays hard from close range.
//                 Medium is off by 3.5% of the ball's width per metre on the
//                 pool tables, 2% on the snooker table (its levels are pitched
//                 finer, as with the stroke); easy by about twice that.
//   farErr        σ of how far off it lines up a far object ball on a pot, in
//                 degrees with the cue ball and the object ball a metre
//                 apart, growing with the square of the distance (4× at 2 m,
//                 9× at 3 m; snooker easy and medium only; ShotOdds.farDeg),
//                 on top of the stroke. It barely touches shots up to a metre
//                 and a half but makes a pot from the far end of the snooker
//                 table a long shot: medium pots a ball 30 cm from the
//                 pocket with the cue ball 2.5 m away about 1 time in 5.
//   think         seconds spent sighting the shot.
//   pickRandom    plays any pot it sees, not the best one.
//   minPotScore   below this it defends instead of potting.
//   shootP        (no brain) below this pot chance, by its own reckoning
//                 (ShotOdds, its eye included), the pot it picked looks
//                 hopeless: it takes the likeliest pot that doesn't, else
//                 plays a safety, if it sees one. `heyball.shootP` instead
//                 on the heyball table, whose tight pockets put most pots
//                 lower.
//   sprayChance   with no pot on, odds of blasting a ball instead of a safety.
//   safetyPool    how many of the top safeties it can't tell apart.
//   safetyErrMult extra aim error on safeties.
//   bihSamples    cue-ball spots tried with ball in hand.
//   position      'none' centre ball; 'safe' only avoids following into a
//                 pocket; 'analytic' scores the leave on the next ball; 'sim'
//                 refines that with the shadow-physics search.
//   tipErr        σ of where the tip lands, in spin-pad units.
//   brain         chooses by pot chance (ShotOdds): which pot, shoot or
//                 play safe, safeties by what they leave, leaves by the
//                 chances they offer (AIStrategy). `shots` likeliest pots
//                 played out for position; below `shootP` it plays a safety
//                 that leaves the opponent less than `safeGood`, weighing
//                 `safeties` of them; `belief` scales the error it thinks it
//                 has (below 1 is overconfident). `plan: 'rack'` plans the
//                 whole rack instead (RackPlan: the order of the balls left,
//                 the shot on the table played for position three balls
//                 ahead and judged by the rest of the rack). `heyball`
//                 overrides any of these on the heyball table.
//   breakTiming   σ of where it stops the timed-break needle (the red window
//                 is ±0.023 wide: easy finds it 6% of the time, pro ~94%).
//   escape        snookered, how well it gets out: `chance` that it looks for
//                 a way out at all (otherwise it plays straight at the ball
//                 and fouls), `rails` the most cushions it tries, `errDeg` σ
//                 of how far it misjudges the route's line, on top of its aim
//                 error. Pro plays the route as found. Legal escapes, billiards
//                 8-ball snookers: easy ~12%, medium ~35%, hard ~65%, pro ~99%.
// Each level is pitched at a player: easy a beginner, medium three months to
// a year in, hard two to five years, pro the aim assist with a top player's
// choices. Pot rates are in-match 8-ball on the billiards table (180 games
// per pairing); "beats" is the stronger level's share of games.
export const PROFILES = {
    // Pots ~23%: random ball choice, never plays safe. Medium beats it ~87%.
    easy:   { aimErrDeg: 0.66, eyeErr: 0.07, powerErr: 0.18, think: 1.5, pickRandom: true,
              minPotScore: 0, sprayChance: 1.0, safetyPool: 3, safetyErrMult: 1,
              bihSamples: 6, position: 'none', tipErr: 0.15, breakTiming: 0.30,
              escape: { chance: 0.6, rails: 1, errDeg: 7 } },
    // Pots ~47%: reliable up close, weak past a metre and on long pots, centre
    // ball; plays safe rather than take a pot it rates under 8% (~1.9
    // safeties a game). Hard beats it ~83%.
    medium: { aimErrDeg: 0.33, eyeErr: 0.035, powerErr: 0.08, think: 1.1, pickRandom: false,
              minPotScore: 0, shootP: 0.08, sprayChance: 0.5, safetyPool: 3, safetyErrMult: 2,
              bihSamples: 50, position: 'safe', tipErr: 0.10, breakTiming: 0.10,
              escape: { chance: 1, rails: 2, errDeg: 4 }, heyball: { shootP: 0.03 } },
    // Pots ~69% (vs medium): an overconfident brain, plays position on the
    // next ball, safe below 50%. Pro beats it ~4 games in 5. Heyball's tight
    // pockets put most pots under 50%, so there it goes for anything above
    // 25%, like a club player: ~2.4 safeties a game instead of ~4.2 (pro
    // ~3.5), and it still beats medium ~3 games in 4.
    hard:   { aimErrDeg: 0.16, powerErr: 0.05, think: 1.0, pickRandom: false,
              minPotScore: 0.02, sprayChance: 0.25, safetyPool: 2, safetyErrMult: 1.4,
              bihSamples: 100, position: 'analytic', tipErr: 0.05, breakTiming: 0.045,
              escape: { chance: 1, rails: 3, errDeg: 1.5 },
              brain: { shots: 3, shootP: 0.5, safeGood: 0.35, safeties: 4, belief: 0.7,
                       heyball: { shootP: 0.25, safeGood: 0.25 } } },
    // Pots ~92-94%: the full brain, the whole rack planned (RackPlan) and its
    // stroke shadow-searched, safe below 70%.
    pro:    { aimErrDeg: 0.03, powerErr: 0.03, think: 0.8, pickRandom: false,
              minPotScore: 0, sprayChance: 0, safetyPool: 1, safetyErrMult: 1,
              bihSamples: 160, position: 'sim', tipErr: 0.02, breakTiming: 0.012,
              escape: { chance: 1, rails: 3, errDeg: 0 },
              brain: { shots: 6, shootP: 0.7, safeGood: 0.45, safeties: 10, belief: 1, plan: 'rack' } },
};

// The same levels on the snooker table (SnookerStrategy plays them). The aim
// errors are tuned to the doc's pot-success targets below, in AI-against-AI
// frames: they come out 2 to 8 times smaller than their pool namesakes',
// as the table is longer and its pockets take a smaller share of the ball.
// The pool fields mean what they mean above; `snooker` holds the snooker
// choices:
//   pick          'random' any pot it sees; 'easiest' the likeliest, colours
//                 weighed a little by value; 'think' plans the break three
//                 balls ahead (ThinkAhead), the colour by value and position.
//   position      'easiest' only: 'safe' keeps the cue ball out of the
//                 pockets, 'analytic' plays for a shot on the next ball.
//   shots         pots planned ahead ('think').
//   judge         the error a leave is judged with: a little worse
//                 than the level's own, so it keeps the cue ball where the
//                 next pot is comfortable, not merely possible.
//   shootP        below this pot chance (its own, times `belief`) it plays a
//                 safety, if one leaves the opponent less than `safeGood`.
//   search        'think': 'quick' plays the planned pot out in the shadow
//                 physics (a quick set, one simulation a frame); null plays
//                 the plan's own stroke.
//   safeties      safeties weighed by what they leave (0: by eye, how far
//                 the cue ball ends from the balls on); `checkPath` skips
//                 those whose cue ball would run into another ball.
//   laySnookers   when it needs snookers, its safeties go for a snooker.
//   breakOff      the opening stroke from the D: `z` where in the D (the
//                 baulk line, metres to the yellow side), `thin` how far the
//                 line passes outside the end red's centre in ball widths (1
//                 would just miss it), `side` (spin-pad units, + toward the
//                 cue ball's side cushion), `power` of a full stroke. Picked
//                 by trial in this game's physics, not from a source: a sweep
//                 over the four, the best played 12-16 times with each
//                 level's error. A miss of the reds comes mostly from the
//                 tip error: side pushes the cue ball off its line, about
//                 5.2° of aim per unit of side. Pro (16 Nov 2026, the line
//                 eased from 0.85 to 0.8, the power from 0.58 to 0.57, after
//                 0.85 missed the pack about once in 200): with its own error
//                 back to baulk 78% of 182 tries, no in-offs, and its line can
//                 turn 0.2° before it misses, about once in 3,400 break-offs.
//                 Hard plays fuller (margin 0.82°, a miss about once in
//                 8,000); medium (a miss about once in 15) and easy fuller
//                 and softer still.
//   foulChoice    after the opponent's foul: 'simple' always plays on;
//                 'basic' puts the balls back after a miss from a snooker;
//                 'judged' weighs the table each way. `maxReplace`: misses
//                 in a row it makes the opponent replay before playing on.
//   concede       snookers needed at which it concedes, with more than 3
//                 reds left, with 1 to 3, and in the colours (0: never).
//   maxBreak      plays on for a maximum (147) instead of claiming.
// Targets (doc section 9, from the pros' and MySnookerStats' numbers): pot
// success easy 30-40%, medium 50-60%, hard 70-80%, pro ~90% (long pots
// ~60%); positional success (a pot followed by another) under 40, 40-60,
// 60-75 and 85-90; each level beating the one below in about 80% of frames.
// Measured in AI-against-AI frames (test/ai.browser.js snookerFrames, 5-12
// frames a level per pairing):
//   met:     hard ~70% pot success and ~60% positional; pro ~91% pot
//            success, long pots ~64%, safety success ~80%; easy 30-33% pot
//            success against easy, positional ~5-20%.
//   not met: easy pots ~23% against medium; medium ~49% pot success and
//            ~35-42% positional; pro positional 72-85% (85 against pro)
//            and no century seen.
//   ladder:  not met. Medium won 8 of 8 frames against easy, hard 11 of 12
//            against medium, pro 5 of 5 against hard: with these gaps in pot
//            success, a frame of dozens of pots almost always goes to the
//            better player.
//   Since the eye and the far ball (eyeErr, farErr, Dec 2026; medium's tip
//            error trimmed 0.08 → 0.06 to keep its potting): against the
//            medium before them (8 frames) ~45% pot success to its ~47%,
//            pots from the far end with the ball half a metre or more from
//            the pocket made half as often, long pots from close range a
//            quarter as often; it won 2 of the 8.
const SNOOKER = {
    // A beginner: goes for one of the two likeliest pots it sees, whatever
    // the value; just hits a red when nothing looks on; looks for a way out
    // of a snooker half the time; always plays on after a foul.
    easy:   { aimErrDeg: 0.083, eyeErr: 0.03, farErr: 0.06, powerErr: 0.16, tipErr: 0.09, bihSamples: 6, think: 1.3,
              safetyPool: 4, safetyErrMult: 1.3, sprayChance: 0.7,
              escape: { chance: 0.5, rails: 1, errDeg: 6 },
              snooker: { pick: 'random', shootP: 0, safeGood: 0, safeties: 0, laySnookers: false,
                         breakOff: { z: 0.146, thin: 0.5, side: 0, power: 0.52 },
                         foulChoice: 'simple', maxReplace: 0, concede: [0, 0, 3], maxBreak: false } },
    // Three months to a year: the likeliest pot, colours a little by value,
    // a shot on the next ball in mind; a safety by eye when nothing is on;
    // escapes off two cushions; puts the balls back after a miss from a
    // snooker.
    medium: { aimErrDeg: 0.06, eyeErr: 0.02, farErr: 0.04, powerErr: 0.08, tipErr: 0.06, bihSamples: 30, think: 1.1,
              safetyPool: 3, safetyErrMult: 1.6, sprayChance: 0,
              escape: { chance: 1, rails: 2, errDeg: 2 },
              snooker: { pick: 'easiest', position: 'analytic', shootP: 0.12, safeGood: 0.3, safeties: 0, laySnookers: false,
                         judge: { aimErrDeg: 0.12, powerErr: 0.08, tipErr: 0.08, eyeErr: 0.02, farErr: 0.04 },
                         breakOff: { z: 0.146, thin: 0.6, side: -0.25, power: 0.45 },
                         foulChoice: 'basic', maxReplace: 2, concede: [4, 3, 2], maxBreak: false } },
    // Two to five years: plans red, colour, red three balls ahead
    // (ThinkAhead) believing itself a little better than it is, plays its
    // stroke out in the shadow physics (the quick set), plays real safeties
    // judged by what they leave, lays snookers when it needs them, escapes
    // off three cushions, chooses after a foul by the table.
    hard:   { aimErrDeg: 0.043, powerErr: 0.05, tipErr: 0.04, bihSamples: 60, think: 1.0,
              safetyPool: 2, safetyErrMult: 1.2, sprayChance: 0,
              escape: { chance: 1, rails: 3, errDeg: 1.2 },
              snooker: { pick: 'think', shots: 3, belief: 0.7, shootP: 0.3, safeGood: 0.3, safeties: 10,
                         judge: { aimErrDeg: 0.08, powerErr: 0.05, tipErr: 0.04 },
                         search: 'quick', checkPath: true, laySnookers: true,
                         breakOff: { z: 0.146, thin: 0.65, side: -0.25, power: 0.5 },
                         foulChoice: 'judged', maxReplace: 4, concede: [3, 2, 2], maxBreak: true } },
    // A top player: the same plan with five pots weighed and its stroke
    // played out in the shadow physics, escapes as found, the best
    // break-off.
    pro:    { aimErrDeg: 0.016, powerErr: 0.025, tipErr: 0.01, bihSamples: 120, think: 0.8,
              safetyPool: 1, safetyErrMult: 1, sprayChance: 0,
              escape: { chance: 1, rails: 3, errDeg: 0 },
              snooker: { pick: 'think', shots: 5, belief: 1, shootP: 0.5, safeGood: 0.4, safeties: 16,
                         judge: { aimErrDeg: 0.06, powerErr: 0.04, tipErr: 0.03 },
                         search: 'quick', checkPath: true, laySnookers: true,
                         breakOff: { z: 0.08, thin: 0.8, side: -0.25, power: 0.57 },
                         foulChoice: 'judged', maxReplace: 6, concede: [3, 2, 2], maxBreak: true } },
};

/** Each level's snooker profile: its pool profile with the snooker numbers
    on top. Pool's brain and position play are not used on the snooker
    table (SnookerStrategy plans the position itself). */
export const SNOOKER_PROFILES = Object.fromEntries(Object.entries(SNOOKER).map(
    ([level, s]) => [level, { ...PROFILES[level], brain: null, position: 'none', ...s }]));

/** The profile `level` plays with on table `mode`. */
export function profileFor(level, mode){
    if (mode === 'snooker12') return SNOOKER_PROFILES[level] || SNOOKER_PROFILES.medium;
    return PROFILES[level] || PROFILES.medium;
}
