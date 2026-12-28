// Turns body-part sliders into whole exercises. A slider sits between 0 (None)
// and 100 (Most), with 50 as an even share.
import { MUSCLE_GROUPS } from './programGenerator'

export const EVEN = 50
export const levelOf = (weights, part) => weights[part] ?? EVEN

// Every 15 points doubles or halves a part's pull, so Most is about 10 times
// an even share. None is exactly zero, never just rare.
export const pullOf = level => level <= 0 ? 0 : 2 ** ((level - EVEN) / 15)

// Shares `count` exercises out one at a time. Each goes to the part furthest
// behind its share (its pull over the exercises it has, plus a half), and a part
// with nothing left in the library is passed over, so the rest share its gap in
// proportion. `order` settles exact ties.
//
// Handing them out this way (Sainte-Laguë) rather than rounding percentages is
// what makes the sliders predictable: raising one part never lowers it and never
// raises another, and a higher count only ever adds.
//
// start = exercises each part already has. Returns the number added per part,
// and the parts in the order they were handed out.
export function shareExercises({ parts, weights = {}, count, available, order = MUSCLE_GROUPS, start = {} }) {
  const has = Object.fromEntries(parts.map(part => [part, start[part] || 0]))
  const ranked = order.filter(part => parts.includes(part))
  const sequence = []
  while (sequence.length < count) {
    let next = null, most = 0
    for (const part of ranked) {
      if (has[part] >= (available[part] || 0)) continue
      const claim = pullOf(levelOf(weights, part)) / (has[part] + 0.5)
      // The margin keeps rounding error from settling a tie.
      if (claim > most * (1 + 1e-9)) { next = part; most = claim }
    }
    if (!next) break
    has[next]++
    sequence.push(next)
  }
  return { counts: Object.fromEntries(parts.map(part => [part, has[part] - (start[part] || 0)])), sequence }
}

// A fresh tie order. With fewer exercises than parts it decides who sits out.
export function shuffled(list) {
  const next = [...list]
  for (let i = next.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [next[i], next[j]] = [next[j], next[i]]
  }
  return next
}

export const tally = (parts, items) => {
  const counts = Object.fromEntries(parts.map(part => [part, 0]))
  for (const part of items) if (part in counts) counts[part]++
  return counts
}

export const isEven = (weights, parts) => parts.every(part => levelOf(weights, part) === EVEN)
export const sameBalance = (a, b, parts) => parts.every(part => levelOf(a, part) === levelOf(b, part))

// Moves one slider. The last part still in can't reach None, since something has
// to fill the list; it stops just above.
export function setLevel(weights, part, level, parts) {
  const alone = !parts.some(other => other !== part && levelOf(weights, other) > 0)
  return { ...weights, [part]: alone ? Math.max(10, level) : level }
}

// Drops the weights of parts no longer chosen, so one that comes back starts
// even. Goes back to balanced if only parts set to None are left.
export function keepWeights(weights, parts) {
  const kept = Object.fromEntries(Object.entries(weights).filter(([part]) => parts.includes(part)))
  return parts.some(part => levelOf(kept, part) > 0) ? kept : {}
}

const listed = names => names.length < 2 ? names.join('') : names.slice(0, -1).join(', ') + ' and ' + names.at(-1)

// What the coach needs to know about these counts, most pressing first.
export function explainShares({ parts, weights, count, available, counts, allParts }) {
  const given = parts.reduce((sum, part) => sum + counts[part], 0)
  const usable = parts.filter(part => available[part] > 0)
  const wanted = shareExercises({ parts, weights, count, available: Object.fromEntries(parts.map(part => [part, Infinity])) }).counts
  const lacking = parts.filter(part => wanted[part] > available[part]), short = lacking.filter(part => available[part])
  const inPlay = usable.filter(part => levelOf(weights, part) > 0)
  if (given < count) {
    const advice = usable.length > inPlay.length ? 'Raise a part that is set to None, or reduce the count.' : allParts ? 'Reduce the count, or add exercises to your library.' : 'Choose more body parts or reduce the count.'
    return { short, important: true, advice, note: `Only ${given} of ${count} can be picked. ${advice}` }
  }
  if (lacking.length) return { short, important: true, note: `Not enough ${listed(lacking)} exercises left to add, so the other parts share the rest.` }
  if (isEven(weights, parts) && count < usable.length) return { short, important: true, note: `${count} exercises can’t cover ${usable.length} body parts. The ones that sit out are chosen at random.` }
  if (inPlay.length === 1) return { short, important: false, note: `Only ${inPlay[0]} is in, so it gets every exercise. Raise another part to share.` }
  return { short, important: false, note: 'Raise a part to give it more. The others make room.' }
}
