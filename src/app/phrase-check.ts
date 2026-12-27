/** Picks three different word positions (1-based, ascending) to ask for, so writing the phrase down is checked. */
export function pickWordPositions(count: number, random: () => number): number[] {
  const chosen = new Set<number>()
  while (chosen.size < 3) chosen.add(1 + Math.min(count - 1, Math.floor(random() * count)))
  return [...chosen].sort((a, b) => a - b)
}

export function checkAnswers(phrase: string, positions: readonly number[], answers: readonly string[]): boolean {
  const words = phrase.split(' ')
  return answers.length === positions.length && positions.every((p, i) => answers[i]!.trim().toLowerCase() === words[p - 1])
}
