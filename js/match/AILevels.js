// The AI's difficulty levels: how faithfully each executes the shot it
// picks, and how well it picks.
//   aimErrDeg     σ of the aim error on the cue ball's line. Small values go a
//                 long way: the object ball's error is ~d/2R times larger
//                 (~16× over a 0.9 m gap).
//   powerErr      σ of the multiplicative power error.
//   think         seconds spent sighting the shot.
//   pickRandom    plays any pot it sees, not the best one.
//   minPotScore   below this it defends instead of potting.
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
//                 has (below 1 is overconfident). `heyball` overrides any of
//                 these on the heyball table.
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
    easy:   { aimErrDeg: 0.70, powerErr: 0.18, think: 1.5, pickRandom: true,
              minPotScore: 0, sprayChance: 1.0, safetyPool: 3, safetyErrMult: 1,
              bihSamples: 6, position: 'none', tipErr: 0.15, breakTiming: 0.30,
              escape: { chance: 0.6, rails: 1, errDeg: 7 } },
    // Pots ~46%: reliable up close, weak past a metre, centre ball. Hard beats
    // it ~83%.
    medium: { aimErrDeg: 0.35, powerErr: 0.08, think: 1.1, pickRandom: false,
              minPotScore: 0, sprayChance: 0.5, safetyPool: 3, safetyErrMult: 2,
              bihSamples: 50, position: 'safe', tipErr: 0.10, breakTiming: 0.10,
              escape: { chance: 1, rails: 2, errDeg: 4 } },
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
    // Pots ~92%: the full brain, shadow-searched position, safe below 70%.
    pro:    { aimErrDeg: 0.03, powerErr: 0.03, think: 0.8, pickRandom: false,
              minPotScore: 0, sprayChance: 0, safetyPool: 1, safetyErrMult: 1,
              bihSamples: 160, position: 'sim', tipErr: 0.02, breakTiming: 0.012,
              escape: { chance: 1, rails: 3, errDeg: 0 },
              brain: { shots: 6, shootP: 0.7, safeGood: 0.45, safeties: 10, belief: 1 } },
};
