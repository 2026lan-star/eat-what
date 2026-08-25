import {
  applyV1Answer,
  buildV1Questions,
  evaluateStopPolicy,
  rankV1,
  selectV1Question,
  type V1Answer,
  type V1Option,
  type V1Question,
  type V1QuestionType,
  type V1RankingItem,
  type V1Restaurant,
} from "../interaction-policy-v1.ts";

export type AdvanceResult = {
  candidates: V1Restaurant[];
  answer: V1Answer;
  answered: Set<V1QuestionType>;
  ranking: V1RankingItem[];
  nextQuestion?: V1Question;
  stop: boolean;
  stopReason: string;
  consecutiveAll: number;
};

export function startQuestion(restaurants: V1Restaurant[]): V1Question | undefined {
  return selectV1Question(restaurants, new Set(), []);
}

export function advanceSession(args: {
  candidates: V1Restaurant[];
  answers: V1Answer[];
  answered: Set<V1QuestionType>;
  question: V1Question;
  option: V1Option;
  consecutiveAll: number;
}): AdvanceResult {
  const candidates = applyV1Answer(args.candidates, args.question, args.option);
  const answer: V1Answer = {
    question_type: args.question.type,
    option_id: args.option.id,
    option_label: args.option.label,
    members: args.option.members,
  };
  const answers = [...args.answers, answer];
  const answered = new Set(args.answered).add(args.question.type);
  const consecutiveAll = args.option.is_all ? args.consecutiveAll + 1 : 0;
  const ranking = rankV1(candidates, answers, 10);
  const nextQuestion = selectV1Question(candidates, answered, answers);
  const questionCount = answers.length;

  if (consecutiveAll >= 2) {
    return { candidates, answer, answered, ranking, nextQuestion, stop: true, stopReason: "two_consecutive_all", consecutiveAll };
  }

  const policy = evaluateStopPolicy({
    candidateCount: candidates.length,
    questionCount,
    ranking,
    nextQuestion,
    consecutiveNoChangeAnswers: consecutiveAll,
  });

  let stop = policy.stop;
  let stopReason = policy.reason;
  if (questionCount < 2 && candidates.length > 3) {
    stop = false;
    stopReason = "prototype_min_2_questions";
  } else if (questionCount === 2 && candidates.length > 10 && policy.margin < 0.06 && nextQuestion) {
    stop = false;
    stopReason = "prototype_target_3_questions";
  } else if (questionCount >= 3 && !nextQuestion) {
    stop = true;
    stopReason = "no_valuable_question_left";
  }

  return { candidates, answer, answered, ranking, nextQuestion, stop, stopReason, consecutiveAll };
}

export function questionScores(candidates: V1Restaurant[], answered: Set<V1QuestionType>, answers: V1Answer[]): V1Question[] {
  return buildV1Questions(candidates, answered, answers);
}
