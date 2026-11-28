'use strict';

const crypto = require('crypto');

const COMPOUND_MATCH_WARNING = 'meal_compound_match_requires_clarification';
const MEAL_VERB_RE = /\b(yedim|yiyorum|yedik|yiyecegim|yiyeceğim|içtim|ictim|içiyorum|iciyorum|kahvaltı yaptım|kahvalti yaptim)\b/i;
const MEAL_VERB_GLOBAL_RE = /\b(yedim|yiyorum|yedik|yiyecegim|yiyeceğim|içtim|ictim|içiyorum|iciyorum|kahvaltı yaptım|kahvalti yaptim)\b/gi;
const LEADING_CONTEXT_RE = /^(bug[uü]n|az once|az önce|sabah|ogle|öğle|aksam|akşam|ara ogun|ara öğün|ogle yemeginde|öğle yemeğinde|aksam yemeginde|akşam yemeğinde)\s+/i;
const QUANTITY_FOLLOWUP_RE = /\b(porsiyon|gram|adet|tane|kase|tabak|yarım|yarim)\b/i;
const MEAL_DETAIL_FOLLOWUP_RE = /\b(tam öğünü|tam ogunu|hangi yiyece|biraz daha net|tam olarak)\b/i;

function normalizeText(value) {
  return String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
}

function compactMealPhrase(value) {
  return normalizeText(value)
    .replace(MEAL_VERB_GLOBAL_RE, ' ')
    .replace(LEADING_CONTEXT_RE, '')
    .replace(/[?.,!]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
}

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}

function primaryParsedItemName(parsed, mealSemanticResult) {
  const parsedName = Array.isArray(parsed && parsed.items) && parsed.items[0] && parsed.items[0].name;
  if (parsedName) return normalizeText(parsedName);
  return normalizeText(mealSemanticResult && mealSemanticResult.mealName);
}

function extractMealPhrase(rawText, parsed, mealSemanticResult) {
  const compacted = compactMealPhrase(rawText);
  if (compacted) return compacted;
  return primaryParsedItemName(parsed, mealSemanticResult) || null;
}

function hasCompoundClarificationWarning(mealSemanticResult) {
  return !!(mealSemanticResult
    && Array.isArray(mealSemanticResult.warnings)
    && mealSemanticResult.warnings.includes(COMPOUND_MATCH_WARNING));
}

function isQuantityClarificationCandidate(rawText, parsed, mealSemanticResult) {
  if (!mealSemanticResult || mealSemanticResult.intent !== 'meal_log') return false;
  if (!mealSemanticResult.needsClarification) return false;
  if (!hasCompoundClarificationWarning(mealSemanticResult)) return false;
  return !!extractMealPhrase(rawText, parsed, mealSemanticResult);
}

function buildQuantityClarificationQuestion(mealPhrase) {
  const subject = normalizeText(mealPhrase);
  if (!subject) {
    return 'Porsiyonu netleştirir misin? Örnek: "1 tane" veya "yarım porsiyon".';
  }
  return `${subject} için porsiyonu netleştirir misin? Örnek: "1 tane" veya "yarım porsiyon".`;
}

function buildQuantityActiveQuestion(fields) {
  const src = fields && typeof fields === 'object' ? fields : {};
  const mealPhrase = extractMealPhrase(src.rawText, src.parsed, src.mealSemanticResult);
  if (!mealPhrase) return null;

  return {
    id: src.questionId || `aq_meal_${crypto.randomBytes(4).toString('hex')}`,
    type: 'meal_quantity_clarification',
    expectedAnswerType: 'quantity',
    questionText: buildQuantityClarificationQuestion(mealPhrase),
    sourceMessageId: src.sourceMessageId || null,
    messageFamily: 'meal_clarification',
    createdAt: src.now,
    now: src.now,
    ttlMs: src.ttlMs,
    mealDraft: {
      draftId: src.draftId || null,
      items: [
        {
          name: mealPhrase,
          quantity: null,
          unit: null,
          amountText: null
        }
      ],
      missingFields: ['quantity'],
      clarificationStep: 'quantity'
    },
    correlation: {
      sourceMessageId: src.sourceMessageId || null,
      pendingId: src.pendingId || null,
      photoAttemptId: src.photoAttemptId || null,
      mediaItemId: src.mediaItemId || null
    }
  };
}

function buildReplayText(answerText, activeQuestion) {
  const answer = normalizeText(answerText);
  const mealDraft = activeQuestion && activeQuestion.mealDraft;
  const mealName = Array.isArray(mealDraft && mealDraft.items) && mealDraft.items[0] && mealDraft.items[0].name
    ? normalizeText(mealDraft.items[0].name)
    : null;
  if (!answer || !mealName) return null;
  if (MEAL_VERB_RE.test(answer)) return answer;
  return `${answer} ${mealName} yedim`;
}

function deriveFollowupExpectedAnswerType(questionText) {
  const normalized = normalizeText(questionText);
  if (!normalized) return 'quantity';
  if (MEAL_DETAIL_FOLLOWUP_RE.test(normalized)) return 'meal_detail';
  if (QUANTITY_FOLLOWUP_RE.test(normalized)) return 'quantity';
  return 'meal_detail';
}

function buildFollowupActiveQuestion(existingQuestion, questionText) {
  const current = existingQuestion && typeof existingQuestion === 'object' ? existingQuestion : null;
  if (!current || !questionText) return null;
  return {
    id: current.id,
    type: deriveFollowupExpectedAnswerType(questionText) === 'quantity'
      ? 'meal_quantity_clarification'
      : 'meal_clarification',
    expectedAnswerType: deriveFollowupExpectedAnswerType(questionText),
    questionText,
    sourceMessageId: current.sourceMessageId || null,
    messageFamily: 'meal_clarification',
    createdAt: current.createdAt || null,
    mealDraft: cloneJson(current.mealDraft),
    correlation: cloneJson(current.correlation || {})
  };
}

module.exports = {
  COMPOUND_MATCH_WARNING,
  extractMealPhrase,
  isQuantityClarificationCandidate,
  buildQuantityClarificationQuestion,
  buildQuantityActiveQuestion,
  buildReplayText,
  buildFollowupActiveQuestion,
  deriveFollowupExpectedAnswerType
};
