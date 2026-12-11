export function isExclusiveChoiceSlotCorrect(
  selectedAnswer: string,
  acceptedAnswers: string[],
  previousSelections: string[],
): boolean {
  const selected = selectedAnswer.trim().toUpperCase();
  if (!selected || !acceptedAnswers.map((answer) => answer.trim().toUpperCase()).includes(selected)) {
    return false;
  }
  return !previousSelections.some((answer) => answer.trim().toUpperCase() === selected);
}
