export function isExclusiveChoiceSlotCorrect(
  selectedAnswer: string,
  acceptedAnswers: string[],
  previousSelections: string[],
): boolean {
  const selected = selectedAnswer.trim().toUpperCase();
  if (!selected || !acceptedAnswers.some((answer) => answer.trim().toUpperCase() === selected)) {
    return false;
  }
  return !previousSelections.some((answer) => answer.trim().toUpperCase() === selected);
}

export function scoreExclusiveChoiceSlots(
  slots: Array<{ selectedAnswer: string; acceptedAnswers: string[] }>,
): boolean[] {
  const acceptedAnswers = [...new Set(
    slots.flatMap((slot) => slot.acceptedAnswers.map((answer) => answer.trim().toUpperCase())),
  )];
  const usedAnswers: string[] = [];
  return slots.map(({ selectedAnswer }) => {
    const correct = isExclusiveChoiceSlotCorrect(selectedAnswer, acceptedAnswers, usedAnswers);
    if (selectedAnswer.trim()) usedAnswers.push(selectedAnswer);
    return correct;
  });
}
