'use strict';

function buildResponsePlan(fields) {
  const src = fields && typeof fields === 'object' ? fields : {};
  if (typeof src.family !== 'string' || !src.family.trim()) {
    throw new TypeError('response plan family is required');
  }
  return {
    family: src.family.trim(),
    tone: typeof src.tone === 'string' && src.tone.trim() ? src.tone.trim() : 'neutral',
    facts: Array.isArray(src.facts) ? src.facts.slice(0, 8).map(item => String(item)) : [],
    uncertainty: src.uncertainty || { level: 'medium', reasons: ['plan_only'] },
    safetyClass: typeof src.safetyClass === 'string' && src.safetyClass.trim() ? src.safetyClass.trim() : 'normal',
    renderHints: ['plan_only', 'no_user_text']
  };
}

module.exports = {
  buildResponsePlan
};
