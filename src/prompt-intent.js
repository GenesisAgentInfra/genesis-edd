// The prompt hook loads before npm installation. Match positive requests for
// work, not a project layout or an application's quoted behavior. The host
// still checks the scope. This module grants no permissions or session binding.
import { routeWorkflowIntent } from './continuation.js';

// Whole-request stops differ from a negative clause such as “do not
// edit the app”, which can be a positive signal for evaluation.
const matches = (...patterns) => text => patterns.some(pattern => pattern.test(text));
const informational = matches(
  /^(?:请|先|帮我|现在|暂时|请问)*(?:停止|暂停|取消|别再|不要继续|解释|介绍|什么是|如何|怎么用|为什么)/,
  /进度如何|到哪(?:一)?步|(?:只|仅)(?:需要?)?(?:讲讲|解释|说明怎么)|^[^。！？,;!?]{0,32}(?:怎么|如何)(?:使用|用)/,
  /^(?:请|先|帮我|现在|仅|只|想|我想)*(?:看(?:看|一下)|知道|了解|总结|汇报|说说|告诉我|检查).{0,45}(?:进展|进度)/,
  /^(?:please |(?:can|could|would) you )*(?:stop|pause|cancel|explain|describe|why|what is|what does|how (?:to|can|do|does)|status (?:of|update))\b/i,
  /^(?:please |can you |could you )*(?:tell me about|summari[sz]e|show me how to|give me (?:an? )?(?:summary|status|update))\b/i,
  /\b(?:check (?:the )?progress|progress update|just explain|only describe)\b/i,
);

const tests = matches(/测试|用例|判定|判断标准|评测包|验收包/, /\b(?:harbor|task\.toml|tests?|verifier|evals?|suite|fixtures?|checks?|criteria)\b/i);
const app = matches(/应用|程序|系统|机器人|助手|客服|软件|产品|业务|逻辑|代码|功能/, /\b(?:apps?|application|agents?|software|implementation|code|codebase|logic|feature)\b/i);
const existing = matches(/现有|已有|现状|当前版本|上线|服务/, /\b(?:service|existing|current|as[- ]is|release|harbor|evals?|edd)\b/i);
const evidence = matches(
  /前后|回归|验收|验证|评测|评估|对比|场景|证据|效果|(?:并|再)检查一下/,
  /\b(?:regressions?|scenarios?|acceptance|evaluat\w*|verify|validate|evidence|before and after|prove|edd)\b/i,
);
const readiness = matches(
  /(?:可以|能否|能不能|是否|能|要不要|该不该)上线(?:吗|了|前)?/,
  /\b(?:release readiness|ready (?:for (?:release|production|launch)|to (?:ship|launch|release|deploy)))\b/i,
);
const assess = matches(
  /评估|评测|测评|验收|上线前|(?:实际|当前|版本的?)表现|实测|跑一遍|跑一下|只检查|验证|测(?:试)?(?:这个|一下|现有|当前)/,
  /(?:跑|执行|运行).{0,12}(?:用例|测试)/,
  /\b(?:evaluate|assess|verify|validate|benchmark|before (?:launch|release|shipping)|test (?:the|this|our|my|it))\b/i,
  /\b(?:run|pass) .{0,32}\b(?:tests?|evals?|suite)\b/i,
);
const change = matches(
  /修复|修好|修正|改好|改掉|改进|实现|开发|新增|(?:添加|增加|加).{0,10}功能|改造|修改.{0,10}(?:逻辑|代码|应用)/,
  /\b(?:fix|repair|implement|build|develop|patch|change|improve|add a feature)\b/i,
);
// A user starting with an empty folder often says “make me a tool”.
// Keep the requested object narrow so writing test reports or mocks stays separate.
const createRequest = /^(?:请|帮忙|麻烦|能不能|能否|可以|想|需要|要|帮我|给我|我们|我|在(?:这个)?空(?:目录|文件夹)(?:里|中)?|从(?:零|0|头)(?:开始)?|用\s*[a-z0-9+#.]{1,16}\s*){0,9}(?:写|做|搭建?|建)一?[个款套段]/i;
const applicationObject = /^.{0,36}?(?:程序|应用|软件|助手|机器人|工具|脚本|网站|系统|网页|插件|CLI|app)/i;
const createEnglish = /^(?:(?:please|can you|could you|help me|i want to)\s+)*(?:write|create|make)\s+(?:me\s+)?an?\s+(?!(?:mock|fake|tests?|report|guide|spec)\b)(?:[\w-]+\s+){0,6}?(?:app|application|program|tool|cli|script|assistant|bot|website)\b/i;
function createApplication(part) {
  const prefix = part.match(createRequest);
  if (!prefix) {
    const request = part.match(createEnglish);
    return Boolean(request && !/^\s+(?:test|report|documentation|guide|spec)\b/i.test(part.slice(request[0].length)));
  }
  const object = part.slice(prefix[0].length);
  const target = object.match(applicationObject);
  if (!target || /测试报告|评测报告|模拟服务|替身/.test(target[0])) return false;
  return !/^的?(?:文档|说明书|测试(?:计划|用例|报告)|验收(?:测试|用例)|评测报告)/.test(object.slice(target[0].length));
}
const preserve = matches(
  /(?:不(?:要|用|能|许|得|需(?:要)?)?|别|禁止|无需|避免|不允许|勿)(?:直接|再|去|做|对.{1,8}进行|擅自)?(?:改|修|动|调整|开发|实现)/,
  /(?:保留|保持).{0,12}(?:应用|程序|系统|机器人|助手|业务逻辑|代码|实现|功能|测试|用例|判定标准)|保持(?:原样|现状|不变)/,
  /\b(?:don['’]t|do not|never|avoid|without|no)\s+(?:\w+\s+){0,3}(?:edit|chang|modif|fix|implement|touch|rewrit|patch)\w*\b/i,
  /\b(?:keep|preserve|leave)\b.{0,45}\b(?:code|logic|app|tests?|verifier|criteria|unchanged|intact)\b/i,
);
const decline = matches(
  /(?:不要|别|不用|无需|不需要|跳过|禁止|停止|取消)\s*(?:再|去|运行|执行|跑|用|使用|做(?:任何)?)?\s*(?:测试|评测|评估|验证|验收|模拟|补|接入|配置|twin|evaluate|develop)/i,
  /\b(?:don['’]t|do not|never|skip|avoid|without) (?:use |using )?(?:twin|evaluate|develop|test|run|verify|assess|mock|add|set up)\b/i,
);
const missing = /缺.{0,12}(?:服务|依赖|数据|环境|接口|API)/i;
// Simulated input records alone say nothing about missing infrastructure.
const mockService = /模拟.{0,14}(?:服务|接口|依赖|API|环境|第三方|数据源|数据库)/i;
const dependency = matches(
  missing, mockService, /桩服务|假服务|替身|外部依赖|依赖服务|测试环境|补.{0,12}(?:服务|依赖|数据|环境|接口|API)/i,
  /\b(?:mocks?|stubs?|twins?|stand-ins?|test doubles?|seed data)\b/i,
  /\b(?:fake|external|missing) .{0,24}?\b(?:services?|data|dependenc(?:y|ies)|api|endpoint)\b/i,
);
const provision = matches(
  missing, mockService, /补齐|补上|补全|补一个|接入|配好|准备.{0,8}(?:服务|依赖)|配置|加.{0,8}假服务|搭建|搭个|跑不起来|跑不通|缺少|缺失/,
  /\b(?:add|supply|provide|attach|connect|set up|wire|configure|missing|blocked|needs?)\b/i,
  /^(?:please |(?:could|would|can) you )*(?:mock|stub)\b/i,
);

// Building a test double and describing an earlier fix should not count as
// editing application logic. Preserve independent fixes in the same clause.
const buildMock = /(?:实现|开发|新增|搭建)(?:一[套个组])?(?:模拟|桩服务|替身)|\b(?:build|implement|develop) (?:an? |the )?(?:mock|stub|twin|stand-in|test double)\b/gi;
const completed = /(?:已(?:经)?|刚刚?)(?:完成了?)?(?:实现|开发|修复)|(?:实现|开发|修复)(?:好|完|了|前后|之前|之后|前的|后的)|(?:现有|当前|这个)实现|\b(?:already |after (?:the )?|before (?:the )?)fix(?:ed)?\b/gi;

function keepApplication(part, index, parts) {
  if (!preserve(part)) return false;
  if (app(part)) return true;
  // “Fix the app, run the tests without changing them.”
  return !tests(part) && !(/\bthem\b/i.test(part) && tests(parts[index - 1] ?? ''));
}

function explicitLanes(text) {
  return [
    ['twin', /\btwin[- ]only\b|^twin$/i],
    ['evaluate', /\bevaluate[- ]only\b|^evaluate$/i],
    ['develop', /^(?:develop(?:$|:)|(?:genesis[- ]?)?edd[ :/-]+develop\b)/i],
  ].filter(([, pattern]) => pattern.test(text)).map(([name]) => name);
}

export function routeUserPrompt(prompt) {
  const result = { schema: 'genesis-edd.prompt-route/1', status: 'unmatched', intent: null,
    authorization: { intent_grants_consent: false, actions: [] } };
  if (typeof prompt !== 'string' || prompt.length > 65536) return result;
  const text = prompt.normalize('NFKC').trim().replace(/\s+/g, ' ');
  if (!text || informational(text)) return result;
  const suggest = (name, reason) => {
    const route = routeWorkflowIntent(name);
    return { ...result, status: 'routed', intent: name, lane: route.lane,
      entry_skill: name === 'evaluate' ? 'evaluate-only' : route.entry_skill, reason };
  };
  const ambiguous = { ...result, status: 'ambiguous' };
  const parts = text.split(/[。！？,;!?]|\.(?:\s|$)|\b(?:but|then)\b|(?=\bwithout\b)/i).map(part => part.trim()).filter(Boolean);
  const keepApp = parts.some(keepApplication);
  const active = parts.filter(part => !decline(part));
  const task = active.join(' ');
  const edits = active.some(part => !preserve(part) &&
    (change(part.replace(completed, '').replace(buildMock, '')) || createApplication(part)));
  const explicit = explicitLanes(task);
  if (explicit.length > 1 || (explicit[0] === 'develop' && keepApp) ||
      (explicit.length && explicit[0] !== 'develop' && edits)) return ambiguous;
  if (explicit.length) return suggest(explicit[0], 'explicit');

  // Existing tests plus a request for a missing service take precedence over
  // a request to report the test results. A substantive app fix is separate.
  const mock = tests(text) && dependency(task) && active.some(part => provision(part) || part.search(buildMock) >= 0);
  if (mock && !edits) return suggest('twin', 'test_dependency');
  if (edits && (evidence(task) || tests(task))) {
    if (keepApp) return ambiguous;
    return suggest('develop', 'change_and_verify');
  }
  const evaluate = readiness(task) || (assess(task) &&
    (app(text) || existing(text) || keepApp));
  if (!edits && evaluate) return suggest('evaluate', 'current_behavior');
  return result;
}
