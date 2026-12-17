import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

export const ROOT = fileURLToPath(new URL('../', import.meta.url));
export const SCHEMA = 'genesis-spec';

// The project is what Genesis EDD judges, and the agent being judged can edit
// every file in it. A CLI installed inside the project could be swapped for
// one that judges differently, so Genesis EDD refuses to work on a project
// that holds its own installation. Throws the refusal; returns nothing.
export function assertOutsideRepo(repo) {
  let root;
  let project;
  try {
    root = realpathSync(ROOT);
    project = realpathSync(path.resolve(repo));
  } catch { return; }
  const relative = path.relative(project, root);
  if (relative !== '' && (relative.startsWith('..') || path.isAbsolute(relative))) return;
  const message = `Genesis EDD runs from ${root}, which is inside the project it would judge (${project}). The CLI that judges a project has to be installed outside it.`;
  throw Object.assign(new Error(message), {
    code: 'RUNTIME_INSIDE_PROJECT',
    gaps: [{ code: 'runtime_inside_project', kind: 'technical', owner: 'user', layer: 'machine', message, path: root }],
  });
}
// Exact files shipped before the public skill was renamed to agent-spec.
const LEGACY_SCHEMA_HASH = 'sha256:a9390e43cec50f174f66d045c5c9c4e5515287e5e55d4ed1efdf26ef21d2b016';
const LEGACY_SKILL_HASHES = {
  'SKILL.md': 'sha256:f9e1f45e779069c9d74459b5df4dcf6e3ccac756e3a5424fc4171ce716cf6ffb',
  'agents/openai.yaml': 'sha256:52b4b1a715ed8689382c0a6dd79c4d036b819e46c8b3e9e30934c168111b1047',
  'references/spec-format.md': 'sha256:b0945ecd8c3ed0d0f7ddcfd13a0ce69433ed2a6f741981e7c3a1c46e8ff063a1',
  'scripts/run.mjs': 'sha256:881a4b48652d858fa99c6cccacd9549910b64631152884beef6bb88a70fc1e9a',
  'scripts/.gitignore': 'sha256:141fc8419b0378e8ff6d3161f01cb89a1165dc7b7230df4448f63bb3797d2735',
};
export const SKILLS = ['edd-entry', 'agent-spec', 'prepare', 'write-eval', 'run-eval', 'evaluate-only', 'twin-only', 'loop-and-implement'];
// A file of the project's own in an installed skill: init never creates,
// changes or deletes it, so a team keeps its additions to a skill there.
export const LOCAL_SKILL_FILE = 'LOCAL.md';
// Each skill's launcher, and the runtime.json beside it that names the CLI by
// its absolute path. Only init writes them, so it writes them again on every
// run, whatever they hold.
const LAUNCHER = 'scripts/run.mjs';
const RUNTIME = 'scripts/runtime.json';
// Earlier shipped versions of skill and schema files. init updates an untouched
// copy and leaves an edited skill file as it is, listed under conflicts. Add
// the outgoing hash here whenever a shipped file changes.
const PREVIOUS_SCHEMA_HASHES = [
  'sha256:e2bb45a21bf435b68c99b13c31a6826009bd0a677a62b99fd3143ed2885abf28',
  LEGACY_SCHEMA_HASH, 'sha256:196585c6747f342958a2ebf70b2e29b312664302c0d79e6b15f658b549a2371b',
  'sha256:2ca194edb19cc4fc87b9d6ef6c58b31f9b75ce49bdde17b970697182d70f89fc', 'sha256:49dafa3760a7df72b9ea34ae9f5eb2479b1f04d7b807146799f2cf35da07743d'];
const PREVIOUS_SKILL_HASHES = {
  'prepare/SKILL.md': ['sha256:74c9857002abd0645764203ca3c9e70fad5e47745c313259c378f6267042875e', 'sha256:3d85c328219b64478766b3afbaccd9f6b922f046c4b2a8116db2fcd540e2ca93'],
  'evaluate-only/SKILL.md': ['sha256:424b8411bfa21493dee32d5d627d0e4d58640799185c30516b13ecb61503de26'],
  'edd-entry/SKILL.md': ['sha256:e87c1290652b6f12549194dce94139203e9eb55db34195b2dc1e1a7b1b04bfff'],
  'write-eval/scripts/authoring.py': [
    'sha256:7f19e28e32dcab52164507bcb8fafa3248a1c490dd0ebbd2e5834fd47a2cd76f',
    'sha256:06b69d3c80567fe7b2e0a9849ec5301c03637c66d86eba97233819257fdec93d',
    'sha256:7dceb29cf35a4687d53d146ffe2f22ccacfe19bc5563034d1b6a963a8b02402c',
    'sha256:05d3ab0f45b599459929a5ca22656a63647cc9161e0ef48387d9751df818bc48',
  ],
  'write-eval/assets/protocols/resend.py': ['sha256:07ee75b48a54a0f25238b1c99ee0f72af136e6720a34bb133acecc8696836e86'],
  'agent-spec/references/prepare.md': ['sha256:744b8db3e685dbd14bdd17bfad3db6ec44b555e9da11a10098a50519155deef7', 'sha256:29418e3c5f4ff435534d6ec277297a78ed76b38c17ca2047facbe08f9da2b749', 'sha256:3f3d9f86f4273a165499f265fa24bbaf2e50031f88286621e5694cecc30f5839', 'sha256:194f557ab7ef397598c26897e8976f00be5a277e9ff4f292b428f61b9030bb53'],
  'write-eval/scripts/finish.mjs': [
    'sha256:84c981137e48744d90940b7aa213e8e88c0e635557e2b0a96707daa3f1c41d5e',
    'sha256:b503f0233a9a64939d387c49145285cbaf574b59237164205ed869f9a808f921',
    'sha256:81b1122c1c7bbc231bc5eb622d36c9630927e9f8a12f809777c1571593c98cec',
    'sha256:10645fcf59c48ddf963c4313041656248f08031f17926fea46102ef13cc939a6',
    'sha256:bae03c4f9d7f58043e9b0acf9487bc8c5c48004f4b30c2f4c985164015cbea3a',
  ],
  'run-eval/scripts/run.mjs': ['sha256:68cc1cd20d84be061912cfaabaa683463598f5c82b577ae096ca77c31dd1c858'],
  'write-eval/scripts/run.mjs': ['sha256:68cc1cd20d84be061912cfaabaa683463598f5c82b577ae096ca77c31dd1c858'],
  'loop-and-implement/scripts/run.mjs': ['sha256:68cc1cd20d84be061912cfaabaa683463598f5c82b577ae096ca77c31dd1c858'],
  'write-eval/references/checks.md': [
    'sha256:9f98cb2648dc39daae21fd90a666892cca2a28b7fb653d12d92261cbc86a6764',
    'sha256:4c9cbaf4984893ebc401640f13ff2d0d1da81e48b3f36a4496fd53eb78d015f8',
    'sha256:eea1320b3ccb1e46d547559a174a9e0a21703376263591969f6efd48d71ba26a',
    'sha256:83522cb87ea93b81004867c2ff2c344672ed7a4040b0f4f2ed83c144c3d2bb19',
    'sha256:ff15f612f6b367c168f6f607fd46764c71afd6b2bec40167b2a5be317eac3852',
    'sha256:2c0df670cbe1dc7816ac590c9ff5181133216cdf8935fc8c31ba3998c0124db5',
    'sha256:dfb2179c841b3269c20852061153dd9e8e7aae38449a049f77a860a7e7bdab0e',
  ],
  'write-eval/assets/checks.py': [
    'sha256:c0c30fbaf363bf03e9fd2ab509e8f83583899e611be99609287a8ea6e6481cbc',
    'sha256:c2c98f4c3be574337c10a80229c160ea81688d9c5fa5fa30cbb5e67681c69ba1',
    'sha256:ee163e4aa9d021542853afe1c02ffe1b62d191339551aa63eec4b5b668ada356',
    'sha256:e6a2ee51572906dd71a9f5b7f621678b10d35e6ad9a43abf59e543523f7adc42',
    'sha256:adac6e57dffd92747afc658c9d3e7f7cc7b145cacd359fe4266bcb8052d9fbae',
    'sha256:cf7f1fe74b5ce0af24124b8ae95b33cfbb31189f6d5047188738ca1dcacbadf5',
    'sha256:cfe221ed7f10bce4f8645bf2bd541e97abeecc2b4c233f315277f27fccb1519a',
  ],
  'loop-and-implement/references/continuation.md': ['sha256:2b6d8f448c62feb8fa7c7bd198f66d6bda26565737d4d2d8b9f0cf6fcd852ac1'],
  'write-eval/assets/protocols/google_calendar.py': ['sha256:c32fe77fa5829b2b6463510b1e2123c2c21b1cc39597426b440b91fdd08c0087'],
  'write-eval/assets/standins/google-calendar.json': ['sha256:3364e263019ad1f93ca5feac61768d7ca7f528fa745bc63c011b93b8d5bf1d4e'],
  'write-eval/assets/native.json': [
    'sha256:ee90bd9689253f3ce5365883d89e431b0185ac6f6fc502dc7c4591dca797b297',
    'sha256:9b418e7266d823d980cace72baffc739cc33a7539f35b6d8d14e758f2773a702',
    'sha256:1ceca48754ef9bb61f03d2314fd3fa97cb48fb76fbd45ac2a4b2e307fae093ae'],
  'write-eval/assets/protocols/onedrive.py': ['sha256:72b1c175b9f08f13add108d2c74f08451bdb54c455a6ae1839c5843fedcc093a'],
  'write-eval/assets/hosted.json': [
    'sha256:64764305ff6a7525af6402c961c7ab4f464de4cbffde337018b361e27dddbc3f',
    'sha256:f687c7bdcfa49ab19269e65054cc095de8fef6eb8f3f24502d60fdabd8663714',
    'sha256:47b9b076d9754d0a832fad4d7828afeb44f3cafa842b686cd00475160985d04d',
    'sha256:6cd2c2f14b8c4f7868ca7ebb4bbcf82de27e90b68f33acde2377735dd81d51db',
    'sha256:ee86ef7b0d7dfede481caf3856ace2bc958fabb54810b447c6e2ce3c831b7b6d',
    'sha256:a9d3dd3bacbcdbfc7c83def46d51452f07e520084e5a01df6dc4fc6c757a8d01',
    'sha256:b9e20ae35b04a4d5ab157819d7940b46a198cd695e08ce244c3c1c51d5c4919d',
    'sha256:6cd60d037c7f0f6585f7fe366fbf7fc4699ab4134230e7f380413f5175cca448',
    'sha256:81994fcd9d81d9b0a4eefa57e89f4f8f17e92cbf36f7b83e87b51b605d0f1055',
    'sha256:863cf443f475cabcf2b2c4aeaf5fd6d1f2d99a1a0d415c32d7495305ed617c54',
    'sha256:60cd08989c3ee08f9f1833c0e45911ae33dc795fb6e5d34964f7b54474ce85d8'],
  'write-eval/assets/standins/slack.json': ['sha256:d958fe7516b71e98035c8dae5f3c6b828f986e53f3eeebdc1711984a3bc23a44'],
  'write-eval/assets/protocols/slack.py': ['sha256:2e7069dd6051fab3b6e0ebe61d5a3d0c0375a84b41b8b91e027393e2f512ed17'],
  'write-eval/assets/standin.py': [
    'sha256:684633ec4a5312de0a20c488a2eed5fb660cf76705ba1e4ee87916388a16e749',
    'sha256:535f8c8743ab7161fe7028057ea4b2d3e5aedc4414dbe3124bc64ff35da8242b',
    'sha256:9afee93266a2f3bcbc995d9c1e3336a5c160b936497a318250315b6ae33d01d9',
    'sha256:0179b2e3ef1113976d9ca4c2d2a320ee645b27d2b2b9b7fa8154e2906678672f',
    'sha256:ad04f03b28f9eebc45dc0b80172a1c941ca5ee50203c21869e80b9ca7a45afbf',
    'sha256:5230ab45398fa783855ae34b9a3093fd447779dfbab025d7d6f3aa92f68070ca',
    'sha256:5ea8a0792223dcd903491b7e9702947ee298736d4ef76c526242f2b69f756472',
    'sha256:4a9b8de2426cd9c9407ab7bee4dd1c5d16f4f7e99ffee99986f3db9ee9bc3a1a',
    'sha256:b3670ef62f9efb1a623ca1a177e283e05979f902643d3c8dab7521196154f132',
    'sha256:4e93b58dc51c6009a3645f7534005b0833f32b76ce348989726db2feae0c26a7',
    'sha256:693d599450684ef3b2d7d2eb1e7293d71deae7c1b18eda2df9a780dd702352e3',
    'sha256:14a0e48fc99376509ee01586fbc8393d6e48a151639bf5775a7f0185b0880c33',
    'sha256:db32e2fbf9bf90d3db79da9fd5cdabfa5f540b4c9f71a8a1e97e6b75739d91fd',
  ],
  'agent-spec/SKILL.md': [
    'sha256:395ef3aa8d4ec7bf84983d445380548464896fb081b687d1ca409ba551fb7e0e',
    'sha256:ae358ea22f676410c02d20aa776b83cedc73f11faa342475050d861d44170f20',
    'sha256:30f21aa021424cfd668244193ec628ac4f4cfabd910f58fa10e08aefae9f0278',
    'sha256:821bffbab777822372edff5d6f4d6b1eece75fd656c0c38e9cb4dc6c94492efe',
    'sha256:527306065f6f79d65768255491f1a7bd4e65d20ea1f9ac737f0ed90858be77be',
    'sha256:43c36578fab04a7b1950d03344f12bfaa0ff79944ed8220a7644731c35335d05',
    'sha256:a3d9d703879b13f1bd5ef04f31eb61c78dd5b053317d2760f54564424e4ae845',
    'sha256:b75bf1927a605b1f31206c889ce5ac651375a08af33a833b70994be24ab3735e',
    'sha256:d80af66e6a393e4673743a7b19754d5da6464dfd0c6e18ce3aab0749ba108175',
    'sha256:8835e97b8ea4ba4e0598f2c29ee1f3a4d147a64d44b5b61ef010bd26c8891836',
    'sha256:bb1ae1d3424b4b3283bde778317be2ef06da8389d51e97f0a7ddd9063b76ae75',
    'sha256:f54e5f917d112443af0a8b139f664859a03486381a83b8103c4fc80691f89b3b',
    'sha256:125c0caf12be5e2e0dac8bb9758105173260d842e9cfe144f3b4d38a1ebc7871',
    'sha256:3cf1a64417fefb329d1a099070c461172a6ae2d7d495fa1a1f1cfdb6aaad9fb5',
    'sha256:f75b8f0f8992fdeb62442b8b3c0cbac772c783a4069d9072a43722e0b307c2a5',
    'sha256:33663ac9eb83b705a9cfd2fcc11fe78805082404804fed590f163d91e1f0ba09',
    'sha256:9d037e3bc2c705df8abf1ecc8a64d9bd56397b9aeca081ffe34f1017932d5993',
    'sha256:469c2182dfc7f4e4b5c2252a28891379daaa7b4f873da1a149035aaea1e5d171',
    'sha256:8778cd7d6dc3c144e96c758f1f149b1ae35c530a3a52df42a5305a832c113142',
    'sha256:5bb03c4d492792be8498845b79b50593f3cac3d191bc0717620b0f913733f872',
    'sha256:fd565bd5caf5b245490ad42877f15b860b5fa19784b00e4d94325503aa270338',
    'sha256:623136ec69bba22784e4bc82ec94cfff9fda331874a39c326aef0604922df191',
    'sha256:65a914f5f4c70bfb05990d84e8309b71bf0b42919be40faa206395440ceaf048',
    'sha256:d4598b6d8824c66f5eec7c3edbd53e4d5d867aca2706bb43e11be1408b9d5319',
    'sha256:449a1c39fb5d46212fa77d38dba491cced18e0a43698a6f5cfe3806064dfa744',
    'sha256:8da0ce9322a2d01b342e98325e0a5e61a4687952c71f2990d3b291bbb839fede',
    'sha256:77b83502c895970be863bf5483d1a52a87c97fa21af1c616677ec3798da7798b',
    'sha256:e9381136d3b41c67607dcf64a8b4d1284c6ca8d7b2705f6ec3632f584e511182',
    'sha256:bdc1df0e5eda66ac3114b304253f337600ab09d00fde6a8a592dde1f62ba794c',
  ],
  'agent-spec/references/commands.md': [
    'sha256:745a643300658ff0e60e56b5abc44b072a53ed1503f8047db69e3da4a5eaef8e',
    'sha256:bac692effb2c406d815a8698fe9858137ec9787cc334691eea7bf92d521e717b',
    'sha256:99f6ffa7cb5f0095d49426190c93db09a71490aa8552d2c15fc980d54d5bdd40',
  ],
  'agent-spec/scripts/run.mjs': [
    'sha256:68cc1cd20d84be061912cfaabaa683463598f5c82b577ae096ca77c31dd1c858','sha256:881a4b48652d858fa99c6cccacd9549910b64631152884beef6bb88a70fc1e9a'],
  'write-eval/references/commands.md': [
    'sha256:a711c4810fa67c6571c47d4e61f41bad2c6f44637fb9f3cfaed9efdc977472da',
    'sha256:6ab7eddc65002214e6845f54d05d9940e178720a61ea94e161a39205a8609c24',
    'sha256:251f616af92f0b442a9a0746b5c84d921d3124a69760c01b5a10f8fc06f897d5',
    'sha256:ab6e64784de3e0898c86319e6de7f2f64e4f6a83f9dd7ae44872d1a3cb49cb2a',
    'sha256:18df2714d8a63bce531eb3aef381b7ccf9cb203b00ed4b4d919fd315b47c36c2',
    'sha256:e2a280d55366a09f6de36fb502661b7c0172d5d047e0396862273315a1faab55',
    'sha256:29c4a147502fc2e574ffe52181e8b9f5286fc5f695973e2fdba2c5ecda0e6eec',
    'sha256:548fb18088e2aaf2a93e33b1474d17a96391ebb60a730ac6c0c5aead81efd431',
    'sha256:fccef6050736924d6b808227c427b79d11ee725dcaa55e4a65885963ee0e5697',
  ],
  'write-eval/SKILL.md': [
    'sha256:14997b142e8d53c25fe758365c2ce84ecf4085f8cf68ec6078126a37977c5de0',
    'sha256:fb70d2c717f2759459a38e44a1cd156602376f391cd1b452325ed7a15671f8e1',
    'sha256:66f49f2a8d75d63e77e7a4761e1ae5d12f2fa5e9582141907201308f6fb5646b',
    'sha256:598d696f48ab498969d039490ee50551d4ad31cc69aeea81c5f73e9b71238c5b',
    'sha256:b0ccab1abad774cb2de2534e0ba3c6bd236255ff1d334bda9ee6b059c6b9afc9',
    'sha256:ce2db552826d3dedabaa1751a66530ee65a8e39dfbfbbe87a6de474fc3346607',
    'sha256:c4f4b16197b15767aff120d2dd2eb8c5fdcb87a59c5fb86d21c11e999e4ba66b',
    'sha256:6e72aaf891c0e32d1623a3b3e168ba608346226e0c5a7efad1e251800959705d',
    'sha256:5d9c08d892a7c8387047f2c405c64aa3ceccc864d2610dd733204443d8f989c0',
    'sha256:2f12bab04718b6498af6c174f45d7d5d36c9f4f2881752977eeaa905b82d2a19',
    'sha256:faf3dd7f0ee5a52adfcd1a781ec126f3d337dcee240f2599c95c4c7f3e01ee30',
    'sha256:1f6e2695f4eebfe730b153f6145c162479f941b3b707346af333337bc2c6a90c',
    'sha256:586ab2f926787018e9239a3ab2d2b2bd1f7c68d72c12a3f290d8a7ce77b592bb',
    'sha256:1d9f5775a02ba0f60a924b4386e9c45c5e0bf90606740d538b1f567446d41e43',
    'sha256:18f6c16b6b3bf6c0dcf62f2430d1be879cffd54a087d006a3a52c2ea7a139e07',
    'sha256:b69332f0b245da3688691ba4e68afd7347b3af23c32a60db44716bdc331e7524',
    'sha256:ad0cc4d57bea70157580b651b65754f28a947ffe23bb93f4f7de76cc8f8db766',
    'sha256:0c328742ffc21f4f9f5dca8519583a289b4dae620927477b27199b06438436e4',
    'sha256:390f4c0a47e84b7d73a6317dbf9ed054d1879944fcfa38bd94016fd171bf889d',
    'sha256:51b2afec0e56f6e2cac81c2392a56917b356e44635ff4dbda80350c0daa93e12',
    'sha256:fb44a892188d2e01bcbc295d5119edd97bde2c63ce22f8bedb52e2d5f76d339a',
    'sha256:bec188e1bf562a8129071249582ebf02b9caee890a2ba7658ab9dcbdfc165182',
    'sha256:87be146556882da7a407d04acb24421ebe392c9d7aae689c97d73584c197e07d',
    'sha256:675229d3b4bdf676d0b8fd25ef6cfb85c709a25cbe78306774f478a7b1e9bfd5',
    'sha256:cad5ef77d6634b22dd1badcad19075892b55ce4bf34c2892eaa21fa04a8d015d',
    'sha256:932a7620049c5328672cdac7f484342c419b6f140e6c0a95d08a955705143012',
    'sha256:26776b5dea8647da4d85b4bf7a3d5556fb2380aaa50663fab0126a0c36691a62',
    'sha256:472a0356857af8f8bed4787d4da630e944888b27cbce22ab644b652832e17383',
    'sha256:976b6a4ccca5150b33dc7b1ef12eb69117dd78731adda7e7739590ca2c14054e',
    'sha256:5588f5cf75bebdf2068d1ee5a1a16fa05e5712d379db19885f43a5d51e0630cf',
    'sha256:a421aa7b9438e0d21bc3f53394c218737bd7c5d778f8d09ddc631246e7e046da',
    'sha256:101fcb732ae8bf68564489750788cc4d9ed9e485f90b1228f0237b4d6bf6948d',
    'sha256:0a3714d4144005f1ada7ff950925ac541593917cedeabdfec009bdc73c15d57d',
  ],
  'write-eval/references/task-package.md': [
    'sha256:45ea9802b29191f985ea5b88227ebdd8ba6099355d80e3e90a68d2cdf97791df',
    'sha256:d3b6a64a7a87de2785377f2f08374515ca822798c5e6244155aeb5fd4f1c41de',
    'sha256:a23eb196a3015ee88b5ee05294ab5680edf51ad10f24683bb6bd65e106382aa7',
    'sha256:4e0d9734535b2a50dece54d593f80a8b6774528858bfa9c09fd8407bf6e2e5c5',
    'sha256:e1a4e40cfce128b60be85df2bab4975240b6b98b5ce323b2f9c59880569a13e2',
    'sha256:dea77886d0dcacefcd6d266851449d411ad24f73566d45cadcc8f68c893d0de7',
    'sha256:52b957ab9d7a30eecfb9b60c456ca02dc7cfe7dfead3cee4bd0b51e6a29717a8',
    'sha256:bc571913cb181720cbd34a344ba6228072740c3f59aff181c2f95e3bbb81b5e4',
  ],
  'run-eval/references/runs.md': [
    'sha256:4df9326436efdd2fb2575c6adf6b1a52d988868deef36223a021ab93e0b30dac',
    'sha256:7cbcc3f3f0727cede8f786c892713b60432b2cab34edd492a389cd55a689c960',
    'sha256:10b607fc991fc045dcb330740125fdc72447861fcd514d3b8d487d1a97c91e57',
    'sha256:6cf872881c4459e9299b3e9dc5f8852d2bd2a07c418a14cc1b0f20845a127820',
    'sha256:46235dd9d86df574c918332ba4a4c8ae31cba48feaf3dd4e0bce46243f7ad7ef',
    'sha256:54062f98a883a71438a541448b460557fb020a0b80cec33ea12380efa9f5d4bb',
    'sha256:8231eed9c096d397fc01c782d9e41e0f284b81f7419de13c1c7afe13113d58cf',
    'sha256:6613a9e8b45086195bdaa8a9b9fb6e2a1a26b76f80355f3a2aba7de1f903ec85',
    'sha256:f69c5b67e0aa50584a8d500a48fe27d86015b6023fb8845f0edeb869f3071238',
    'sha256:929d6a115845eafc094f3fe9c2622bfd7a45da22d80005d95a10b22d6cfa9a0f',
    'sha256:8fd6ce673ba164efb8453abf41e08297b1fb8f2feadb880b0409a2543b646e44',
    'sha256:1920ab143fdcb5610bb6ab13428df70ea047631618180420cd7165c0abc91497',
    'sha256:c3c33a382d2d04228575c8a4904042c0fbce56df8a34f14a7b37f316aec755d7',
    'sha256:bbdeb88a8ed9b5e54fb25aaff3c8fcb6970f80625c2442e1621a3e0fb10e51ed',
  ],
  'run-eval/SKILL.md': [
    'sha256:9e6975435e163bcec1c9c062ba3f25c2ee0647d70800524ee8c4940b628efb6d',
    'sha256:8b2ed234fed724f54e48b33e304069420e1d18607d978f635c83f49011a6f4db',
    'sha256:bb2291f89b41962b0d8ea9caff335369fb8fbc46fc48c00c56190a1da98c2ab8',
    'sha256:a19a0b1798bcd38d7f19fd820e63d6cb84b0f6439fbfd05d6d8b2500c1ffad3d',
    'sha256:a3724085f8f7e9e6c6c2f74fd17fbf0abfb6f491d469a8c40494f8d0ad8670d8',
    'sha256:8fddec75515f022b89f80a6554ea3478ce3edd2e4060fee05aeb5979f169a526',
    'sha256:54ca5a6953b8928c332358907406c73be79ffd94f6965b4980d8833496678dba',
    'sha256:2b5c57e6e90a58a57912b5dbe5d8cd7ae60720308906674334b8f3347104e310',
    'sha256:cdaaaf6693a96c53e057a077829c8ef6f99b29ba61b36eadf5a3df9121835951',
    'sha256:9a1cf78aecae7609aed594accfcf1f621f72334c746d80dfc96bc7cef79b6dee',
    'sha256:6fd6ad8257be72eafa7eff7246d107589ecc0e4722db76b12d6f4eec4a7979e3',
    'sha256:224b7b7ecc72123fc70b6d33aa31db7cfa0e1f5a38d561bb83c7c98f0e4ebfb7',
    'sha256:cfd89725369b48ad1b2f83c0859957357c8c9348c60e79b7f49dfadc4c2ba3c5',
    'sha256:ffb9e10f3f25bffc007ed9381df23cb3d1e31b64dc8088352302158215f75ba7',
    'sha256:0f46f119fcc49a84dff2fd55274aee5ae5c80c9b4c7c99b5d3bc4999d01bded8',
    'sha256:8559cf63ec10a5d6323d1e620ab163f6c0619018536ec5653efb4507c070d021',
    'sha256:296897d67a464063536748a9365e914689072f50cf7b0decd3aceb929bc5b7e3',
    'sha256:6d91c065e882409f53dbc19356d718dd8bcb3fbd54f44e439c67d4f17d953b39',
    'sha256:92517345f833a0de9a74347cf857391b6b9910aa87dedd70e7ab2a04c36762dc',
    'sha256:9e3f1fc5a30250626efd6aa149966e98a7c6155599eb381cf7f38ecd98f65f80',
    'sha256:c4a1f6b745ec72123905e48863519698d5b423bb0620708a4b5ddff0ad496662',
    'sha256:773f7b648124d54adaaa560eddfdafb09c74d20513af543ceda445d2c1c15013',
    'sha256:03db1f642182b4a4bb2df0cb4cf76183fc2c550f0ba9dc474d849cb57dc971f7',
    'sha256:59d96f10ec7a70aa86be7f27722caec071a2ddd98138f17ddf35da7987996893',
    'sha256:7d96ff3ca028d5e322ddf1e5ecdd1c79de1601ff142383f3c5d8e27ef89a3ea4',
    'sha256:52f4044ddb5c3a110ee71b9012bcfe769e957ade0c6abd5c1768f630e67ca4be',
    'sha256:bc4bae68c2de6b683d3ced21c707e84e07a9a2a24d66571e6863c2b8ca5b870a',
    'sha256:85ad7412ec1aa7bfa2fc8a5767b7458c505933cdda9523df3e1fc522ef990d63',
    'sha256:6b86b9bbd4ca640ae6afc9014346fa5e6a78799f59b27df49fe30f3b28affb69',
    'sha256:b802180b32d50045260d1f670b70a5ea289464db9fc97b6347ee5eb2e151ea8b',
  ],
  'run-eval/references/run-records.md': [
    'sha256:0f2bafd0cf20299e5ab7d0f28ffbdbc657450d986d56cd708352ec1e761c5c61',
    'sha256:389a8ae7e97bd9e0ef6716f17c15fbddaf193a27f65bd4799cd825ef5ecd3024',
    'sha256:c187814a77aa95d7a820159ac7475d86fca61b492ac6e025494a2c443b846998',
    'sha256:c907c59be9416c241534a85affd4475e4848f5ada7213ec5e596365d779c047d',
    'sha256:21a0764116d0cf70248da814001ee1ad252d4f70a620beb37224aef2fcbcdb66',
    'sha256:7f402c9906fe836e36cc56dc5af0b6585a976dff37e895a7ca0e3ca1ee202a9d',
    'sha256:8989ddf78fdf04961097093226aff8c008d6f5edbfca1428e5581c2409e21e16',
    'sha256:363285b7a55092afce817558294f41352c856dd7198ff6e09508698bc3eeae93',
    'sha256:86fb100fa97266203d14722d974b8ae8720a6f4fe0155493392a8487f82bcc83',
    'sha256:d252a27575046dffa820d0b0114f71114ea28bf690dc0a16033a9f3cedb4bb52',
    'sha256:3073fe0d31d94be53dbf820dcd63375c1a1ab31d7d72f96176680293c36da3eb',
    'sha256:b81cb4ca0909f18cc00e05d0089f19028029e3da7cbff0e69e5aa7ba0e3590ee',
    'sha256:325d17e9c105d7141149bfcefc48e21ab98e1908544de82d8550e83b05594458',
    'sha256:36657260b4cdba8ad3c65c2f24727af579edf19a4afd6580fc3d40173b2910d8',
    'sha256:53469c8e5e872b8c56f68753175a1e03e3e2285a2ea4946d5e31267b4ca70b84',
  ],
  'write-eval/references/harbor.md': [
    'sha256:df3b41925cc26d102f58608537d27f901152fa8bab0e8c72d39dfa59045a2d87',
    'sha256:560385a1e4ac0c91e0a1699c52b15ef5038181ec6cc9cf3e47bedaedebbabbfa',
    'sha256:bd52fadcf7d57fd7312862e0c401172e09ccfdc13fd12fe85331c9d915dd0887',
    'sha256:ba2a636a5a9b63c032e89d61a831c30ae2d4dcb66dcb0daaaad9aec4b7cb0e99',
    'sha256:3ef7c497b7c9fe45e3e72b9062f163e243b25b46d83ef59c2266720f9d6378bb',
    'sha256:9916303b5193a5db63a73424be1dd5ca01129268e8c7e995f4ab0a8bd3507ee2',
    'sha256:93a3d8f51e60bb85c764812f216183a966d5106ddac9ef621af87c38eddcb141',
    'sha256:d15c51dbcdc60294b0318c96b4de8c8c2da82a9cfac95bb78f5f3b24df58c946',
    'sha256:4b7e6215b844cbdc5071b1bd622121221c00bf4228c26fa82b174713fc057b4c',
    'sha256:c4894acdc731881b116489c674aff91bcdfce121d8c31571f97ec8929b86561b',
    'sha256:0c761ca769a691e019e8ff40be54f21fb4a16c332151d16afe3a16ee23bcbd1b',
    'sha256:f7414979e0e734aac83bcda8a55b45e9e720088d9e371821867121cf5a58b9fb',
    'sha256:8d27f41985463ee7203835c22e9b05af3d38807f7a830eedc698a2130df9c3f4',
  ],
  'write-eval/examples/reportbot/README.md': [
    'sha256:bf5dd52a3ba5841323e7eac5907e852d8855fe6d3f277b9fd91ee112d8ee01f2',
    'sha256:769c96e74910964b847d3ac0abc8fb1368b1a7c65b12e02902a31e3ca1e226c1',
    'sha256:21c120695f0e346e9f4f934e412d5e9f924be18e283b370bde89a851ced88386',
  ],
  'write-eval/assets/genesis.sh': ['sha256:c990c8dd5f3c582fc48b6012ad0b5a54ea5e4ff1e2af1fb511ccb826bfd1e366'],
  'write-eval/references/verifier.md': [
    'sha256:2f9393ac13542d785b075e0e74aef44f5cf99b0f5a62ebaabc9a8380e828e998',
    'sha256:e39ea228b886880a82e39b1289db236ac8f454ed489219a0efe4739a2792d95a',
    'sha256:7b3e5904b3cf5deb3e99d89f64353fb0604fb14bd6b6d790acd1a81f707b3f48',
    'sha256:8dc75c26c057374faa40a2f34c14fb0340a546e90203ecbcba893be68309f330',
    'sha256:43b166ad028cf13feca35dc29755e54ee8f356ea8c3343d8903237dcc9ef156b',
    'sha256:8af35f32c10e3621dfce1efbef09cb63ed29e8e123beb04c1e28ba7c5be23cc0',
    'sha256:7348afd20706b8f67b32387d5aa856a9fe7cead800d3bf7ee23e98de20ec6dee',
    'sha256:7c50e4e4605bdb7c10fef763a0bfc435581f2a1167cd5e16c0b6cbd3dcf3497d',
  ],
  'write-eval/references/environment.md': [
    'sha256:31d92b5e480d9774d76b8e1f19b4a4c44f2116de0ede302ecf06a6b79c0be318',
    'sha256:ed505c34ebc4b441a1f3bd432132d92bbb46ebec04b2c9af7b9c85593b56fcae',
    'sha256:99dc8c6b82488b4b38662309a5f8c91aad636aba27af8afbec868e8afea8a054',
    'sha256:6c35b8304c3f2f902a9c662ec234cfa1d1a58cf46d9f0750661664266fc3ac03',
    'sha256:4bcc28a36a429cf241661d2db7c6c7f458b0f20183f72a052b17ecd3b248051d',
    'sha256:e2ce972d95abc375dc89df2034b912acdb33ff701ed7e91886fd23e49d79cc16',
    'sha256:50b827232d9df5f55ed603fc8d670440f5cd877b33f581b82aa7ee0768aaa964',
    'sha256:2fdf829960bd1d0f9fe3f381f6991aa460ff828cbd6df72eb7ee513060c7eb77',
    'sha256:b685f82053c46456c153e5919313fa6a0b411b0b9a661bfc9430e81240697281',
    'sha256:3c0edfe8d6e27f1616383b99dc7363cbeee0a21b6f5354e8194848014709523a',
    'sha256:a6c94d4caf466172ea52c3b0fbbefc0a2515f9b1abb76d3f1d88051d3a579d5e',
    'sha256:36f276b1f48e7688a87b0d1b22206cbf14442e4b3b1473cf4a39ce15b170e5cf',
  ],
  'loop-and-implement/SKILL.md': [
    'sha256:82098bbbe760871e6266740aa4bc2e99fe56a668ea64671031ecf189869dbdfc',
    'sha256:328a694deaed8062b9e9f32420e4b165fc527c196599868f2366f306e09657f4',
    'sha256:edfdebe6731a36f54715d8505c0f6340b9e879ddf723d8182b1f0bdab5e7dbb5',
    'sha256:23ac13c23c3ac1e97410de89b3bd32db8b2e317c34372baa480c93919f7f79a1',
    'sha256:e084307e3e17c1dfd7c2a6c79c81de39232d28dd81ec4633f963300c92534490',
    'sha256:f6d465429f1ba6b352a61a3b26bd35be1e5ee9f2203dd207f24b2a89a4fe69dc',
    'sha256:78cb4a36c233eba396b384f41c7dcbdf106feb5b266951b1a17a97663e928832',
    'sha256:02d47d51ad3bcb6f8899622e70526fbf750a5047ce98661fd4df55e034356921',
    'sha256:1a71597ec5058d525133aec2936dec054800dc665d2769c9b1736417bce7ff9d',
    'sha256:bfa2ba559def320af39c227eaa3e4356ebeba2434585906c564cabe32f977450',
    'sha256:ea1eb703dbfd3abb9298d0f340a6d417a8c3c726ba2b1f9dbe638d58d100753b',
    'sha256:e79cd72a62901799677e08255b33d091e99468ec43ea41bf11f4fb32211ced66',
    'sha256:1e9e8d9d5d2b3b444fb229160fc26c9734dd5ebb4b4a4cb55d17c73b776eb9a4',
    'sha256:22ad58395c3ebcb7e3fd7f80e1cc133ced5465f29c6fd2c9afe8bd4ef2a64968',
    'sha256:8997cedd6d6ef680612c2c7e0998533b539c5d38c6a4d6e555615f72731a1638',
    'sha256:d7eb44a8a4b3fef1dea09bf7918e191b0274b9fa80243c160f23fb0d6c7826a0',
    'sha256:55d71f2878658c51cd064c1f714e1b4fda90310289cf5fcfdace6e3c06a44f45',
    'sha256:4a1448d2a066606f033d580d6ab97751a823077150c3a67d3f3c23eb5c879f51',
    'sha256:98df566c338c876b81cd1256a4929f19f42e85ee8769e14276c286649a664713',
    'sha256:f07a309ace0b4f2b536b7d4ae7edc5b4f17bb497200e733e5e767942c1a65fd6',
    'sha256:e9c49e99f64bdb767bd6eaf4e2417e153a827ef9b96a7ae28fe1db14e744fb41',
    'sha256:0ca9ca5950b07c1f246990dc8233d3896d35fa263fd892c1a866d83a8a323a66',
    'sha256:925e75baf7076dbc83b9e4377d99f7d8b8f01b2640c22b5642e32ab16d567128',
    'sha256:c17c1f7a57aa5e34d6612716b068d6bfc271abf1dc4341820c7a10a5e159e5e2',
    'sha256:5c7f55d66ada5f2c0425bf2828ffb60003ef995c7a972a0708e91d1f30a5b18b',
  ],
  'loop-and-implement/references/loop.md': [
    'sha256:0cb1255bfbebe071950ce6b7c858a00c5c8e2de919091743af7186d6fc5ba78d',
    'sha256:601bdbaa4ff3013e81b2308ef77230984f7a4f3a67f434762130665a7e4d21a5',
  ],
  'loop-and-implement/references/direct.md': [
    'sha256:7638e14388654e1c6853dbfadcb650faa85a51b6dcbf0fa67caf25b7ddc5512a',
  ],
  'loop-and-implement/references/causes.md': [
    'sha256:3f5b896818485b047912cbf99ee6f37e8595d9b8c9fa3a18d987c9c4eae5e6f1',
    'sha256:fed6186d87e5e8b7682cb726639ae9337248b3284834f4a5ba4f5c3df64005a3',
    'sha256:846036f466d4294c74adeac22c87a3ebf0432e4f8845b5d1f32ecd929fe8ce18',
    'sha256:d268e3fc5783897c66f82c3bbe16aa5a65cf1e52b57e6f0ee4c3cda1eb31a21c',
  ],
  'agent-spec/references/spec-format.md': [
    'sha256:daa1623fb6cb2d7a541e2e631380499dbfc5fc3211b0e8eb42051e58c08162b3',
    'sha256:d4cbcad1a7bd10e8464e7e383bc2548fe44139be88e73b74e016ab6a043bf79e',
    'sha256:62e7023193fddbd61a1726d388c52dc3530a68bd5578f9095d3d846f029869b2',
    'sha256:b0945ecd8c3ed0d0f7ddcfd13a0ce69433ed2a6f741981e7c3a1c46e8ff063a1',
    'sha256:99a3389ea7a87d2c61077a5f81252d39f594d6e86d5ad21f939c779020b56619',
    'sha256:7fc70e45daeb8334e30c2c40d0dd18de1f8593f3987bbc4275fba63de4af8a58',
    'sha256:72dcc8e43234509dac8eec197e670fd4dd43a5111deba5a0a8eb4bdd88cb88e4',
    'sha256:6fb88d1b37864df50c624b2b4715edbc22a4f1135ec6c3a17f0fba34be3f2636',
    'sha256:9405b14ef77b98654219f003e4a3d455efc77e70be2faa0546d562e3b1c18f8c',
    'sha256:a2366d84cd06e3d95a93bce96fdeba8b37c90a3aa06c7eb86df5c82f70636e4f',
    'sha256:68af04a5ca0ad904be46b8848ce7ef1dd0ace879382b5f13f7885b0f3a7ee0d2',
    'sha256:0bc27e727a654b52135b5be91f11f7ecbe1f64389f96032d3dba379e2d20433a',
    'sha256:63a6e7013708eb4bd17bb526eef4e0fb67e7cbb76f0d3d8635b3bb5dd05650d4',
    'sha256:046434294c30f6545f45a9c44b93addd5c3d2f39321b7ab4f34225652fc8b784',
  ],
  'write-eval/examples/reportbot/.genesis/edd/report-submission-notifications/evals/submit-failure-s1/tests/checks.json': [
    'sha256:45dc740258bd10610c08cf72d899d076bc69a8563652eb1fd0ef641de375f7b2',
  ],
  'write-eval/examples/reportbot/.genesis/edd/report-submission-notifications/evals/submit-success-s1/tests/checks.json': [
    'sha256:1d8f1d55c8505c1ee7df003995e12d4131d7e6622eea9d5caeb4ddb19329d472',
  ],
  'write-eval/references/review.md': [
    'sha256:b2cfcf238fc8c17f05eb8f2ae8682d6e53f322a71c92d0f05c0c78b1583be487',
    'sha256:446d16a13dcf5b074b85f224664b57c1f665c936a6166239b12a456b986d7719',
    'sha256:4e032af7b5277e08455b0cbc21d6e57394f2258a72b7fc4ad9986cca0014f909',
    'sha256:996f83cb259c77319269b7fba151de6b5c6c2d79205a9dedee3c5f969c6ccdad',
    'sha256:0b9a6a741e9d899d028626d24ac663d11a586273a5f960a9c90e8bfb1e2ac6f1',
    'sha256:956c97c6f3899454bbec38b902205afaa5f76293f146f0cfd38f24b364e61155',
    'sha256:d87deb6f8639b53215820d648430068d9f12a1226adc56a63a19afe6f87f3353',
    'sha256:147fcbf4a62c3714eabee7fe46daefe76c5768ecfab608a8d125ac23b7a6bfbb',
    'sha256:f64b5116b8ee41732d3df4e6b80ed326659c88f4e8d0542cd356adb8d1cdce8f',
    'sha256:ea47939b85864a1c62a620316fd4fd0d839e982129b9c35373ea05fb96acc26a',
  ],
  'write-eval/examples/reportbot/.dockerignore': [
    'sha256:0ed2f109490a48faf8bc3ade6f4c152a59d80479a2726fd162176d1d8f92caab',
  ],
  'write-eval/examples/reportbot/.genesis/edd/harness/PROJECT.md': [
    'sha256:5ef24bc440703b6b72446c9b7037493d1e74845df7e39a351d38cd4b5392a4cf',
    'sha256:d694a4c67af93a019c5a4ad56ef325ee7dea52b20419ffaa23928978d481fa5d',
  ],
  'write-eval/examples/reportbot/.genesis/edd/harness/reportbot_agent.py': [
    'sha256:6c0434fbfee538ee2b8a9a00f8f880daff80b19f394bd561e9cfbf350d15ce2c',
  ],
  'loop-and-implement/references/review-and-accept.md': ['sha256:4881ba4fbc89e891726a9bf89c99bcded27c1cb20fcdf78f2f7cc33576f32a4e'],
  'run-eval/references/confirming.md': [
    'sha256:88cae066d97bc83856a5bc19d9dae43562e355b8d7b30bd0553edf9c6e2e140d',
    'sha256:03688ee58f29e3467a04819b6a4799457b0be21fee424455650ec327bd1f7587'],
  'write-eval/references/harbor-live.md': [
    'sha256:e431bc2a9550608b088171c711797e4a611e574506c85eb884e678ef0f3a46b0',
    'sha256:ffd1787289d49a54e97434b119d19903c0051e19584837830c65ea9d0510a1eb', 'sha256:ad0ab35f17bf0c4484e5302ba089635e13ad713a09a1a520e1b5ccf2eba72269'],
  'write-eval/references/judgment.md': ['sha256:27ae7ddc636f1fe4dd27a49d0b8f12cf04ac3a8c81a20675412a46efc03f1c56', 'sha256:26af2e15747206ddb922e94b0e9f5aae82916e009522ea9af528c4970dcdaf27'],
  'write-eval/references/prove.md': [
    'sha256:d5a04f95c66f46862fa90abe0489f41c5dede29f0d0dd5b913fe0ac88df8ca04',
    'sha256:64fbafbcb349ca1ed34992a6dc629fdc97f5337716c351a31fc2a05e4b3c2494',
    'sha256:4d82f45cb02a7f097b6c53e624e7cc48a19dbe99bd0209e8e9f5d311a92314dd','sha256:2c32279298153c5cd2556c0b931b1f0497d60e3b865700ac48a0bc0fa02f42a4', 'sha256:c358df997fbb254df06bab03a8600bd3120a6710951b3ab91273feb59879f286'],
  'write-eval/references/readiness.md': ['sha256:4bf856b03e32ef3b4d5bb351f01a7ca2b3dc1160241066de4b1994de257f0554', 'sha256:4c9e03839ab27a5984d57aa70f89cf1d48b9f1d93976e90e583be95327803eec'],
  'write-eval/assets/record.py': [
    'sha256:0a5f053724d5188a314331f363bd4888aa02c862a4fba51b0d70aff8214c20cb',
    'sha256:252aec60cc26399135b89515322ffe72eecefe22b87ca6d00bc6f5029141b84b',
    'sha256:19b5e74712f520823085076fef08446d94e071fdfd828fb51f042a38ce558014',
  ],
  'write-eval/references/harbor-images.md': ['sha256:5a4c2c03a552ef9f3dcbe73e4c768949dae6edb878e91ef93f3795576b51f5e3'],
};
// Files Genesis itself writes are not changes to the application.
const GENERATED = ['openspec/', '.genesis/', ...SKILLS.flatMap((skill) => [`.agents/skills/${skill}/`, `.claude/skills/${skill}/`])];
export const isGenerated = (file) => GENERATED.some((prefix) => file.startsWith(prefix));
export const digest = (value) => `sha256:${createHash('sha256').update(value).digest('hex')}`;
export const readJSON = (file) => JSON.parse(readFileSync(file, 'utf8'));

// The characters Docker takes for blanks around a line of an ignore file
// and around the pattern after a `!`. A byte order mark is none of them.
const DOCKER_BLANK = '\\t\\n\\v\\f\\r \\u0085\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000';
const dockerTrim = (text) => text.replace(new RegExp(`^[${DOCKER_BLANK}]+|[${DOCKER_BLANK}]+$`, 'g'), '');
// The path of a pattern as Docker cleans it: no `.` part, a `..` taking the
// part before it away, no slash at either end. A `..` that leads out of the
// context stays, and matches nothing in it.
function cleanPattern(pattern) {
  const rooted = pattern.startsWith('/');
  const parts = [];
  for (const part of pattern.split('/')) {
    if (!part || part === '.') continue;
    if (part !== '..') parts.push(part);
    else if (parts.length && parts.at(-1) !== '..') parts.pop();
    else if (!rooted) parts.push(part);
  }
  return parts.join('/');
}

// Whether an ignore file of Docker keeps .genesis out of an image built from
// the folder it is read for. A .genesis line (`.genesis`, with or without a
// leading slash, a trailing slash or `/**`) leaves everything under .genesis
// out. A line after it that starts with `!` takes back in what its pattern
// matches, so one that can match .genesis or a path under it undoes the
// rule: a pattern is read from the root of the context, so that is one whose
// first part can match the name .genesis, or one that starts with `**`. A
// first part with a character class or an escape is not read here and
// counts as one that can. A second .genesis line after such a line does not
// put the rule back: the classic builder still copies what the `!` line
// named. A `!` line before the first .genesis line undoes nothing.
//
// A line is read as Docker reads it: a byte order mark is dropped at the
// start of the file only, the blanks around a pattern are those Docker
// takes for blanks (a byte order mark is none), and the path of a pattern
// is cleaned before it is matched, so `app/../.genesis` is the pattern
// `.genesis`, in a rule and after a `!` alike.
// { holds, undone }: undone is the first `!` line that undid the rule, null
// when no .genesis line is there or the rule holds.
export function genesisRule(text) {
  let found = false;
  let undone = null;
  for (const [index, raw] of String(text ?? '').split(/\r?\n/).entries()) {
    const line = dockerTrim(index === 0 ? raw.replace(/^\uFEFF/, '') : raw);
    if (!line || line.startsWith('#')) continue;
    const negated = line.startsWith('!');
    const pattern = cleanPattern(negated ? dockerTrim(line.slice(1)) : line);
    if (!negated) {
      if (/^\.genesis(?:\/\*\*)?$/.test(pattern)) found = true;
      continue;
    }
    if (!found || undone) continue;
    const [first] = pattern.split('/');
    const reaches = first.includes('**') || /[[\\]/.test(first)
      || new RegExp(`^${first.replace(/[.+^${}()|]/g, '\\$&').replaceAll('*', '.*').replaceAll('?', '.')}$`).test('.genesis');
    if (first && reaches) undone = line;
  }
  return { holds: found && !undone, undone };
}
// What is wrong with an ignore file whose .genesis rule does not hold, as the
// words that follow the file's name in a message: it has no such line, or a
// later line takes part of .genesis back in. null when the rule holds.
export const genesisRuleGap = (text) => {
  const { holds, undone } = genesisRule(text);
  return holds ? null : undone ? `does not keep .genesis out: its line \`${undone}\` takes a path under .genesis back in after the .genesis rule` : 'has no .genesis rule';
};

export function writeJSON(file, value) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, { flag: 'wx' });
}

export function projectRoot(repo) {
  const root = realpathSync(path.resolve(repo));
  if (!lstatSync(root).isDirectory()) throw new Error('Project path must be a directory.');
  return root;
}

// Generated files stay in the selected project, including on repeated installs.
export function localPath(repo, relative) {
  const target = path.resolve(repo, relative);
  if (!target.startsWith(`${repo}${path.sep}`)) throw new Error('Path escapes the project.');
  let current = target;
  while (current !== repo) {
    if (existsSync(current) && lstatSync(current).isSymbolicLink()) {
      throw new Error(`Refusing generated path through a symlink: ${current}`);
    }
    current = path.dirname(current);
  }
  return target;
}

export function listFiles(directory) {
  if (!existsSync(directory)) return [];
  return readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))
    .flatMap((entry) => {
      const file = path.join(directory, entry.name);
      if (entry.isSymbolicLink()) throw new Error(`Symlink is not a spec artifact: ${file}`);
      return entry.isDirectory() ? listFiles(file) : [file];
    });
}

export function openspec(repo, args, { allowFailure = false } = {}) {
  const result = spawnSync(process.execPath, [
    path.join(ROOT, 'node_modules/@fission-ai/openspec/bin/openspec.js'), ...args,
  ], {
    cwd: repo, encoding: 'utf8', timeout: 30_000, maxBuffer: 8 * 1024 * 1024,
    env: { ...process.env, OPENSPEC_TELEMETRY: '0', DO_NOT_TRACK: '1', NO_COLOR: '1' },
  });
  if (result.error) throw result.error;
  if (result.status !== 0 && !allowFailure) {
    throw new Error(`OpenSpec failed: ${result.stderr || result.stdout}`);
  }
  let data;
  try { data = JSON.parse(result.stdout); } catch {
    throw new Error(`OpenSpec did not return JSON: ${result.stderr || result.stdout}`);
  }
  return { ok: result.status === 0, data };
}

export function requireProject(repo) {
  assertOutsideRepo(repo);
  const configFile = localPath(repo, 'openspec/config.yaml');
  if (!existsSync(configFile)) throw new Error('This project has no openspec/config.yaml: Genesis EDD is not initialized here (genesis-edd init).');
  const config = parse(readFileSync(configFile, 'utf8'));
  if (config?.store) throw new Error('Genesis EDD v0.1 requires project-local OpenSpec artifacts; external stores are not supported.');
  const file = localPath(repo, 'openspec/genesis.json');
  const project = readJSON(file);
  if (project.version !== 1 || !['new', 'existing'].includes(project.mode)) {
    throw new Error('Invalid openspec/genesis.json.');
  }
  // A clone of a project committed without its schema cannot write or read a Spec.
  const schemaRoot = path.join(ROOT, 'schemas', SCHEMA);
  const missing = listFiles(schemaRoot).map((file) => `openspec/schemas/${SCHEMA}/${path.relative(schemaRoot, file)}`)
    .filter((file) => !existsSync(localPath(repo, file)));
  if (missing.length) {
    throw new Error(`${missing.length === listFiles(schemaRoot).length ? `openspec/schemas/${SCHEMA}/ is missing` : `${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} missing`}, so OpenSpec cannot read this project's Specs. \`init --mode ${project.mode} --agent none\` writes the schema again without changing other files or installing skills; a clone has it once openspec/schemas/ is committed.`);
  }
  return project;
}

// Installs the OpenSpec project files, the Spec schema and the skills. A
// shipped skill file the project edited is left as it is and listed under
// conflicts, with the digest of what is installed and of what this release
// ships; everything else is written. A skill's LOCAL.md is never touched.
// Each skill gets its own launcher and runtime.json, written again on every
// run. A non-skill file that differs, such as openspec/genesis.json of
// another mode, still stops init before it writes anything.
export function initProject(repo, mode, agent) {
  if (!['new', 'existing'].includes(mode)) throw new Error('--mode must be new or existing.');
  if (!['codex', 'claude', 'both', 'none'].includes(agent)) throw new Error('--agent must be codex, claude, both or none.');
  assertOutsideRepo(repo);
  const writes = [];
  const legacySkills = [];
  const conflicts = [];
  // keep: a file the project may own, written only while it is missing.
  // force: a file only init writes, written whatever it holds now. skill: a
  // shipped skill file, left alone and reported when it was edited.
  const add = (relative, content, previousHash, flags = {}) => writes.push({ file: localPath(repo, relative), relative, content, previousHash, ...flags });
  const configFile = localPath(repo, 'openspec/config.yaml');
  if (existsSync(configFile)) {
    const config = parse(readFileSync(configFile, 'utf8'));
    if (!config || typeof config !== 'object' || config.store) {
      throw new Error('Expected project-local OpenSpec config without a store pointer.');
    }
  } else add('openspec/config.yaml', `schema: ${SCHEMA}\n`);
  add('openspec/genesis.json', `${JSON.stringify({ version: 1, mode }, null, 2)}\n`);
  const schemaRoot = path.join(ROOT, 'schemas', SCHEMA);
  for (const file of listFiles(schemaRoot)) {
    const relative = path.relative(schemaRoot, file);
    add(`openspec/schemas/${SCHEMA}/${relative}`, readFileSync(file, 'utf8'), relative === 'schema.yaml' ? PREVIOUS_SCHEMA_HASHES : undefined);
  }
  const agentDirs = agent === 'both' ? ['.agents', '.claude'] : agent === 'none' ? [] : [agent === 'codex' ? '.agents' : '.claude'];
  // The launchers name the CLI by its absolute path, never through PATH.
  const runtime = `${JSON.stringify({ cli: path.join(ROOT, 'cli/genesis-edd.js') }, null, 2)}\n`;
  for (const directory of agentDirs) {
    // The skill as shipped before it was renamed is replaced only when every
    // file of it is as shipped; otherwise it stays, and its files are listed.
    const legacy = localPath(repo, `${directory}/skills/genesis-spec`);
    if (existsSync(legacy)) {
      const expected = { ...LEGACY_SKILL_HASHES, 'scripts/runtime.json': digest(runtime) };
      const found = new Map(listFiles(legacy).map((file) => [path.relative(legacy, file).split(path.sep).join('/'), digest(readFileSync(file, 'utf8'))]));
      const differ = [...new Set([...found.keys(), ...Object.keys(expected)])].sort().filter((file) => found.get(file) !== expected[file]);
      if (differ.length) {
        conflicts.push(...differ.map((file) => ({ file: `${directory}/skills/genesis-spec/${file}`, installed: found.get(file) ?? null, shipped: expected[file] ?? null, skill: 'genesis-spec' })));
      } else legacySkills.push(legacy);
    }
    for (const skill of SKILLS) {
      const skillRoot = path.join(ROOT, 'skills', skill);
      for (const file of listFiles(skillRoot)) {
        const target = path.relative(skillRoot, file).split(path.sep).join('/');
        if (target === LOCAL_SKILL_FILE || target === RUNTIME) continue;
        const relative = `${directory}/skills/${skill}/${target}`;
        if (target === LAUNCHER) add(relative, readFileSync(file, 'utf8'), undefined, { force: true });
        else add(relative, readFileSync(file, 'utf8'), PREVIOUS_SKILL_HASHES[`${skill}/${target}`], { skill });
      }
      // Each skill starts the CLI through its own launcher, so none depends
      // on another skill being installed.
      add(`${directory}/skills/${skill}/${RUNTIME}`, runtime, undefined, { force: true });
    }
    // The installed skills run this machine's checkout, so another clone
    // cannot use them: each one stays out of Git and every clone runs init.
    // A .gitignore of the user's own there is theirs to keep.
    for (const skill of SKILLS) add(`${directory}/skills/${skill}/.gitignore`, '*\n', undefined, { keep: true });
  }
  // Check the entire install before writing anything. A file other than a
  // skill file that differs stops init; an edited skill file is a conflict.
  for (const write of writes) {
    if (!existsSync(write.file)) continue;
    const current = readFileSync(write.file, 'utf8');
    if (current === write.content || write.keep) continue;
    if (write.force || [write.previousHash].flat().includes(digest(current))) {
      write.update = true;
      continue;
    }
    if (write.skill) {
      write.conflict = true;
      conflicts.push({ file: write.relative, installed: digest(current), shipped: digest(write.content), skill: write.skill });
      continue;
    }
    throw new Error(`Existing file differs; left unchanged: ${write.file}`);
  }
  const created = [];
  const updated = [];
  for (const { file, content, update, conflict } of writes) {
    if (conflict) continue;
    if (update) {
      writeFileSync(file, content);
      updated.push(path.relative(repo, file));
      continue;
    }
    if (existsSync(file)) continue;
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, content, { flag: 'wx' });
    created.push(path.relative(repo, file));
  }
  for (const legacy of legacySkills) rmSync(legacy, { recursive: true });
  for (const directory of ['openspec/specs', 'openspec/changes']) {
    mkdirSync(localPath(repo, directory), { recursive: true });
  }
  // A .gitignore does not untrack files: skill folders an earlier install
  // committed stay in Git until they are removed from the index.
  const warnings = [];
  const folders = agentDirs.flatMap((directory) => SKILLS.map((skill) => `${directory}/skills/${skill}`));
  const tracked = folders.length ? spawnSync('git', ['-C', repo, 'ls-files', '-z', '--', ...folders], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }) : null;
  const committed = tracked?.status === 0 ? folders.filter((folder) => tracked.stdout.split('\0').some((file) => file.startsWith(`${folder}/`))) : [];
  if (committed.length) {
    warnings.push(`Git still tracks skill folders an earlier install committed: ${committed.join(', ')}. They point at this machine's checkout, and their .gitignore does not untrack them; \`git rm -r --cached\` of those folders takes them out of Git and leaves the files on disk.`);
  }
  if (conflicts.length) {
    warnings.push(`${conflicts.length === 1 ? 'An installed skill file differs' : `${conflicts.length} installed skill files differ`} from what this release ships and ${conflicts.length === 1 ? 'was' : 'were'} left as ${conflicts.length === 1 ? 'it is' : 'they are'}: ${conflicts.map((entry) => entry.file).join(', ')}. Every other file is installed. A skill's ${LOCAL_SKILL_FILE} is the project's own place for additions; init never writes it.`);
  }
  return { repo, mode, agent, created, updated, conflicts, migrated: legacySkills.map((file) => path.relative(repo, file)), warnings, schema: openspec(repo, ['schema', 'validate', SCHEMA, '--json']).data };
}

export function changeDirectory(repo, name) {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name) || name === 'archive') {
    throw new Error('Change name must be lowercase kebab-case and cannot be archive.');
  }
  return localPath(repo, `openspec/changes/${name}`);
}

// What `git status` lists under the given paths, or everywhere: [{ code, file }]
// with Git's two-letter code ('??' for untracked). Ignored files are not
// listed. untracked 'normal' lists a wholly untracked folder once, as `dir/`.
// null where Git cannot say.
export function gitStatus(repo, paths = [], untracked = 'all') {
  // -z gives every path as it is, without the quoting Git applies to names
  // with quotes, backslashes or control characters.
  const status = spawnSync('git', ['-C', repo, 'status', '--porcelain', '-z', `--untracked-files=${untracked}`, ...(paths.length ? ['--', ...paths] : [])],
    { encoding: 'utf8', timeout: 10_000, maxBuffer: 64 * 1024 * 1024 });
  if (status.status !== 0) return null;
  const entries = status.stdout.split('\0');
  const listed = [];
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index];
    if (entry.length < 4) continue;
    const code = entry.slice(0, 2);
    listed.push({ code, file: entry.slice(3) });
    // A rename or copy is followed by its source path. A renamed file is
    // gone from its old place, which is a change too.
    if (/[RC]/.test(code)) {
      index += 1;
      if (code.includes('R') && entries[index]) listed.push({ code, file: entries[index] });
    }
  }
  return listed;
}

// Commit and application files changed since it; null where Git cannot say.
export function codeState(repo) {
  const git = (args) => {
    const result = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', timeout: 10_000, maxBuffer: 64 * 1024 * 1024 });
    return result.status === 0 ? result.stdout.trim() : null;
  };
  const listed = gitStatus(repo);
  // Sorted, so the identity of the code does not depend on what is staged.
  const changed = listed === null ? null : [...new Set(listed.map((entry) => entry.file))].filter((file) => !isGenerated(file)).sort();
  return { head: git(['rev-parse', '--verify', 'HEAD']), changed, git };
}

// The content digest of the application code: the commit's files with the
// changed paths as they are on disk, listed from a scratch index. --info-only
// hashes each file through the project's Git filters, as a commit of it would,
// without writing objects. Files Genesis writes, such as the evals and the
// Spec, are not code. This is the identity a run records for its code, so
// two records with the same digest ran the same code. null where Git cannot
// say.
export function applicationDigest(repo, commit, changed) {
  const scratch = mkdtempSync(path.join(os.tmpdir(), 'genesis-edd-index-'));
  const env = { ...process.env, GIT_INDEX_FILE: path.join(scratch, 'index') };
  const git = (args, input) => spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', env, input, maxBuffer: 256 * 1024 * 1024 });
  try {
    if (git(['read-tree', ...(commit ? [commit] : ['--empty'])]).status !== 0) return null;
    // Git lists a repository inside the project with a trailing slash; the
    // index records it as a link to its commit.
    const paths = changed.map((file) => file.replace(/\/$/, ''));
    if (paths.length && git(['update-index', '--add', '--remove', '--info-only', '-z', '--stdin'], paths.join('\0')).status !== 0) return null;
    const listed = git(['ls-files', '--stage', '-z']);
    if (listed.status !== 0) return null;
    const entries = listed.stdout.split('\0').filter((entry) => entry && !isGenerated(entry.slice(entry.indexOf('\t') + 1)));
    return digest(entries.join('\0'));
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

// The application code as it is now, in the form a run records it: the
// commit, the application files changed since it, and the content digest.
export function applicationSnapshot(repo, state = codeState(repo)) {
  const { head, changed } = state;
  if (changed === null) return { commit: null, changed_files: null, digest: null, note: 'Not a Git repository; the code is not pinned.' };
  const content = applicationDigest(repo, head, changed);
  return { commit: head, changed_files: changed, digest: content, ...(content ? { digest_of: 'content' } : {}) };
}

// Files the operating system or an editor leaves beside the real ones: Finder
// and Explorer metadata, swap files and backups. They never take part in a run
// and are not files of a change.
export const isLeftover = (file) => /^(?:\.DS_Store|Thumbs\.db)$|\.sw[op]$|~$/.test(path.basename(file));

// Files of a change that belong in Git, each with what a clone lacks without
// it: the change's Spec folder, the OpenSpec project files and the Spec schema
// they name, the .gitignore that keeps only the run records out, the project
// kit, and the change's eval packages, expected baseline results, the
// reviewer's verdicts, the user's checks confirmation, reports and acceptance.
const committedArtifacts = (repo, name) => ({
  [`openspec/changes/${name}/`]: 'Spec of this change',
  'openspec/config.yaml': 'OpenSpec project files',
  'openspec/genesis.json': 'OpenSpec project files',
  [`openspec/schemas/${SCHEMA}/`]: 'Spec schema',
  '.genesis/edd/.gitignore': null,
  // Runtime records are optional. Legacy projects have neither to commit.
  ...(existsSync(path.join(repo, '.genesis/edd/runtime.json')) ? { '.genesis/edd/runtime.json': 'project runtime' } : {}),
  ...(existsSync(path.join(repo, `.genesis/edd/${name}/runtime.json`)) ? { [`.genesis/edd/${name}/runtime.json`]: 'change runtime' } : {}),
  '.genesis/edd/harness/': 'project kit',
  [`.genesis/edd/${name}/evals/`]: 'eval packages',
  [`.genesis/edd/${name}/spec-drafts/`]: 'kept Spec drafts',
  [`.genesis/edd/${name}/baseline-expectations.json`]: 'expected baseline results',
  [`.genesis/edd/${name}/review.json`]: 'reviewer verdicts',
  [`.genesis/edd/${name}/confirmed.json`]: 'checks confirmation',
  [`.genesis/edd/${name}/reports/`]: 'reports',
  [`.genesis/edd/${name}/accepted.json`]: 'acceptance record',
});

const either = (items) => (items.length > 1 ? `${items.slice(0, -1).join(', ')} or ${items.at(-1)}` : items.join(''));

// How to change one rule that ignores files of the change. A rule that ignores
// a folder keeps out everything in it, and Git cannot take back a file whose
// parent folder is ignored, so only the folder itself can be taken back.
// `.genesis/*` ignores what is in .genesis/, so a later `!.genesis/edd/` takes
// that folder back. `.genesis/**` also ignores each file below it on its own,
// which `!.genesis/edd/` does not take back.
function ruleFix(pattern) {
  const folder = pattern.replace(/^\//, '').replace(/\/$/, '');
  if (folder === '.genesis/*') return `add \`!.genesis/edd/\` after \`${pattern}\`, or ignore only \`.genesis/out/\` instead`;
  if (folder === '.genesis' || folder === '.genesis/**') return `instead of \`${pattern}\`, ignore \`.genesis/*\` and add \`!.genesis/edd/\` after it, or ignore only \`.genesis/out/\``;
  if (folder === 'openspec') return `remove \`${pattern}\`, or add \`!openspec/\` to the project's .gitignore after it`;
  return `narrow \`${pattern}\` so it matches none of these files`;
}

// Which of those files a .gitignore rule keeps out of Git, such as a project
// that ignores all of `.genesis/` or `openspec/`. Files already tracked still
// count: the rule keeps every new package, report or acceptance out.
// Read-only; nothing outside Git is ignored. Returns { paths, warning }: the
// ignored ones, and a warning, or null.
export function ignoredArtifacts(repo, name) {
  const artifacts = committedArtifacts(repo, name);
  // -z gives each match as four fields, source, line, pattern and path, so a
  // source with a colon in it, such as a Windows path with its drive letter,
  // is read as it is. -v also prints a path a `!` rule matched last, which is
  // not ignored.
  const result = spawnSync('git', ['-C', repo, 'check-ignore', '--no-index', '-v', '-z', '--stdin'],
    { input: Object.keys(artifacts).join('\0'), encoding: 'utf8', timeout: 10_000 });
  const fields = [0, 1].includes(result.status) ? result.stdout.split('\0') : [];
  const matches = [];
  for (let index = 0; index + 3 < fields.length; index += 4) {
    const [source, line, pattern, file] = fields.slice(index, index + 4);
    if (!pattern.startsWith('!')) matches.push({ path: file, pattern, rule: `\`${pattern}\` in ${source}:${line}` });
  }
  if (!matches.length) return { paths: [], warning: null };
  const paths = matches.map((entry) => entry.path);
  const rules = [...new Set(matches.map((entry) => entry.rule))];
  const lacks = [...new Set(paths.map((file) => artifacts[file]).filter(Boolean))];
  const fixes = [...new Set(matches.map((entry) => ruleFix(entry.pattern)))];
  return {
    paths,
    warning: `Git ignores files of this change that must be committed: ${paths.join(', ')} (${rules.length === 1 ? 'rule' : 'rules'} ${rules.join(', ')}).${lacks.length ? ` Without them a clone has no ${either(lacks)}.` : ''} Change ${rules.length === 1 ? 'the rule' : 'the rules'} so these files are committed: ${fixes.join('; ')}.`,
  };
}

// Which of the given paths Git ignores and does not hold. Git lists a wholly
// ignored, untracked folder once, even one that holds more than was asked for,
// such as all of `.genesis/` with its run records: the paths asked for inside
// it are named instead. A file deeper inside one of them is named only when a
// rule ignores that folder itself (`ignoredFolders`, which the warning of
// ignoredArtifacts names), as with new packages in a partly tracked folder.
// Under a rule such as `*.log` or `.env` that keeps one file out on its own it
// is not: no warning names that rule, and the file may hold a secret.
function ignoredUntracked(repo, paths, ignoredFolders) {
  const result = spawnSync('git', ['-C', repo, 'ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--directory', '--', ...paths],
    { encoding: 'utf8', timeout: 10_000, maxBuffer: 64 * 1024 * 1024 });
  if (result.status !== 0) return [];
  const folders = ignoredFolders.filter((item) => item.endsWith('/'));
  return result.stdout.split('\0').filter(Boolean).flatMap((entry) => {
    if (paths.includes(entry)) return [entry];
    if (folders.some((folder) => entry.startsWith(folder))) return isLeftover(entry) ? [] : [entry];
    return paths.filter((item) => item.startsWith(entry) && existsSync(path.join(repo, item)));
  });
}

// The files of this change that Git does not hold as they are now: its Spec
// folder, the OpenSpec project files and schema, its eval packages, expected
// baseline results, reports and acceptance, the project kit and the .gitignore
// of the run records, including those a .gitignore rule keeps out. Ignored run
// records, other ignored files and leftovers are not listed; a wholly
// untracked folder is listed once, unless it holds only leftovers. null
// without Git.
export function uncommittedArtifacts(repo, name) {
  const listed = gitStatus(repo, [`openspec/changes/${name}/`, 'openspec/config.yaml', 'openspec/genesis.json', `openspec/schemas/${SCHEMA}/`,
    `.genesis/edd/${name}/`, '.genesis/edd/harness/', '.genesis/edd/runtime.json', '.genesis/edd/.gitignore'], 'normal');
  if (listed === null) return null;
  // Git lists an untracked folder by its name alone, so its files are read.
  const own = (entry) => !isLeftover(entry.file) && !(entry.code === '??' && entry.file.endsWith('/')
    && (gitStatus(repo, [entry.file]) ?? [entry]).every((inside) => isLeftover(inside.file)));
  const ignored = ignoredUntracked(repo, Object.keys(committedArtifacts(repo, name)), ignoredArtifacts(repo, name).paths);
  return [...new Set([...listed.filter(own).map((entry) => entry.file), ...ignored])].sort();
}

// The Map a Spec is written against is copied into its change folder, so it is
// committed and reviewed with the Spec. Genesis keeps its own output out of Git.
export const mapCopy = (name) => `openspec/changes/${name}/business-map.json`;

// The fields of a Map's record that the CLI works out from the Map itself,
// and never takes from genesis.json: at spec new, at spec remap, and again at
// every spec validate and spec export.
export const MAP_COMPUTED = ['snapshot_id', 'analysis_status', 'mode', 'freshness', 'coverage', 'coverage_scope'];

// What a Map says about itself, read from the file. `mode` says what a Map
// covers: map for the whole project, change for the Map of a Genesis change
// review, which covers what that review analyzed and is recorded with
// coverage_scope partial. Genesis writes change-report.json beside the Map
// of a change review; a Genesis before MAP_FIELDS wrote no mode, so such a
// Map is unknown, unless a record of it already said change, which is kept:
// it only narrows what the Map is taken to cover. freshness compares the Map
// with the commit checked out now. Returns { fields, freshness, warnings }.
export function mapFacts(repo, document, { changeReport = false, recorded = null } = {}) {
  const declared = document?.mode ?? null;
  const mode = changeReport || declared === 'change' || (declared === null && recorded?.mode === 'change') ? 'change'
    : declared === 'map' ? 'map' : declared === null ? 'unknown' : String(declared);
  const warnings = [];
  if (mode === 'change') {
    warnings.push(`This Map comes from a Genesis change review (${declared === 'change' ? 'its mode is change' : changeReport ? 'change-report.json is beside it' : 'its record says so'}): it covers only what that review analyzed, not the whole project. It is recorded with coverage_scope partial, and a Genesis review that starts from it covers only those flows.`);
  } else if (mode === 'unknown') {
    warnings.push(`This Map does not say whether it maps the whole project or a change review: Genesis before ${MAP_FIELDS} wrote no mode, and nothing beside it marks a review, so it is recorded with mode unknown.`);
  }
  const freshness = mapFreshness(repo, document?.source);
  if (freshness.warning) warnings.push(freshness.warning);
  const coverage = mapCoverage(document?.coverage);
  if (coverage && coverage.entries_planned < coverage.entries_total) warnings.push(outsideFlows(coverage, skipReasons(document.coverage)));
  return {
    fields: {
      snapshot_id: document?.snapshot_id ?? null, analysis_status: document?.analysis_status ?? null,
      mode, freshness: freshness.status, ...(coverage ? { coverage } : {}), ...(mode === 'change' ? { coverage_scope: 'partial' } : {}),
    },
    freshness, warnings,
  };
}

// Reads the Map chosen for a change, at spec new, spec new --adopt or spec
// remap. Its bytes are copied as they are, so the copy keeps the digest of
// the file Genesis wrote.
export function readMap(repo, mapFile, name) {
  const file = path.resolve(repo, mapFile);
  const bytes = readFileSync(file);
  const document = JSON.parse(bytes.toString('utf8'));
  if (typeof document?.snapshot_id !== 'string' || !document.snapshot_id || !['complete', 'partial'].includes(document.analysis_status)) {
    throw new Error('Map must be a Genesis business-map.json with snapshot_id and analysis_status.');
  }
  const mode = document.mode ?? null;
  if (mode !== null && mode !== 'map' && mode !== 'change') {
    throw new Error(`Map has a mode Genesis EDD does not know: ${JSON.stringify(mode)}. Genesis writes map for a full map and change for the Map of a change review.`);
  }
  const facts = mapFacts(repo, document, { changeReport: existsSync(path.join(path.dirname(file), 'change-report.json')) });
  const warnings = [...facts.warnings];
  const edited = editedMapFiles(repo, document.source);
  if (edited) warnings.push(edited);
  const { coded, total } = codeNamedSteps(document.flows);
  if (coded) {
    warnings.push(`${coded} of the ${total} steps in this Map belong to flows Genesis has not described yet and are named from the source code: by a line of code, or by the entry point for a flow's trigger. The copy at ${mapCopy(name)} is committed with the Spec, so that code goes into Git too.`);
  }
  return {
    bytes,
    record: { status: 'available', path: mapCopy(name), sha256: digest(bytes), ...facts.fields },
    code_named_steps: coded,
    warnings,
  };
}

// Until Genesis describes a flow, its steps are named by lines of source code.
export function codeNamedSteps(flows) {
  const steps = (Array.isArray(flows) ? flows : []).flatMap((flow) => (Array.isArray(flow?.steps) ? flow.steps : []));
  return { coded: steps.filter((step) => step?.support === 'static_fact').length, total: steps.length };
}

// The entry counts of a Map's `coverage`, or null when it has none in the form
// Genesis writes. Genesis marks a Map complete once the flows it planned are
// finished, even when entries were left out of them.
const COVERAGE = ['entries_total', 'entries_planned', 'entries_skipped', 'entries_unhandled'];
function mapCoverage(coverage) {
  if (typeof coverage !== 'object' || coverage === null || COVERAGE.some((key) => !Number.isInteger(coverage[key]) || coverage[key] < 0)) return null;
  return Object.fromEntries(COVERAGE.map((key) => [key, coverage[key]]));
}

// How many skipped entries each reason covers, such as `2 budget, 1 test_helper`.
function skipReasons(coverage) {
  const reasons = (Array.isArray(coverage?.skipped_entries) ? coverage.skipped_entries : [])
    .map((entry) => entry?.reason).filter((reason) => typeof reason === 'string' && reason);
  const counts = new Map();
  for (const reason of reasons.sort()) counts.set(reason, (counts.get(reason) ?? 0) + 1);
  return counts.size ? [...counts].map(([reason, count]) => `${count} ${reason}`).join(', ') : null;
}

// The warning for entries outside a Map's planned flows, from its recorded
// coverage counts.
export function outsideFlows(coverage, reasons = null) {
  const { entries_total: total, entries_planned: planned, entries_skipped: skipped, entries_unhandled: unhandled } = coverage;
  const parts = [...(skipped ? [`${skipped} skipped${reasons ? ` (${reasons})` : ''}`] : []), ...(unhandled ? [`${unhandled} not handled`] : [])];
  return `This Map's planned flows cover ${planned} of the ${total} entries Genesis found${parts.length ? `: ${parts.join(' and ')}` : ''}. Its analysis_status says whether those flows are finished, not whether the whole project is mapped, so an entry outside them is not described by the Map.`;
}

// Files the Map was read from that have edits not committed yet. Freshness
// compares the commit, while impact.md evidence is read from the working tree.
function editedMapFiles(repo, source) {
  const files = source?.files;
  if (typeof files !== 'object' || files === null || Array.isArray(files)) return null;
  const { head, changed } = codeState(repo);
  if (!head || !changed) return null;
  const edited = changed.filter((file) => Object.hasOwn(files, file));
  if (!edited.length) return null;
  const named = `${edited.slice(0, 5).join(', ')}${edited.length > 5 ? ', …' : ''}`;
  return `${edited.length} of the files this Map was read from ${edited.length === 1 ? 'has' : 'have'} uncommitted edits (${named}). Its freshness compares commit ${short(head)}, not those edits, while impact.md evidence is read from the working tree, so the Map and that evidence may describe different code.`;
}

const short = (commit) => commit.slice(0, 7);
// The Genesis commit from which a Map records `mode` and `source`. Genesis EDD
// does not depend on Genesis: a Map without them is still accepted.
const MAP_FIELDS = '9c0c914';
const SHA256 = /^sha256:[0-9a-f]{64}$/;
const REVISION = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
// The path rules of Genesis's own contract: relative, POSIX, no control
// characters, no empty, `.` or `..` segment.
const repoPath = (file) => file.length > 0 && !/[\u0000-\u001f\\]/.test(file) && !file.startsWith('/')
  && !/^[A-Za-z]:/.test(file) && file.split('/').every((segment) => !['', '.', '..'].includes(segment));

// Whether a Map still matches the commit checked out now. Genesis records,
// under `source`, the commit it read (`revision`), whether uncommitted changes
// were read with it, whether files it would have read were left out, and every
// file read with the SHA-256 of its bytes as the commit stores them, which is
// what `git show <revision>:<path>` prints. The same bytes are read here from
// the commit checked out now. A file added since is not listed, so `verified`
// says nothing about new files. Returns { status, warning, commit }: commit
// is the one compared with, or null when none was.
export function mapFreshness(repo, source) {
  const unverified = (reason, commit = null) => ({ status: 'unverified', warning: `Whether this Map still matches the code was not checked: ${reason}`, commit });
  if (source === undefined || source === null) {
    return unverified(`it does not record the code it was read from, which Genesis before ${MAP_FIELDS} did not do. A Map from Genesis ${MAP_FIELDS} or later can be checked.`);
  }
  const files = source?.files;
  if (typeof source !== 'object' || Array.isArray(source) || !REVISION.test(source.revision ?? '')
    || typeof source.worktree_dirty !== 'boolean' || !['complete', 'partial'].includes(source.integrity_status)
    || typeof files !== 'object' || files === null || Array.isArray(files) || !Object.keys(files).length
    || Object.entries(files).some(([file, sum]) => !repoPath(file) || typeof sum !== 'string' || !SHA256.test(sum))) {
    return unverified('its source is not in the form Genesis writes.');
  }
  if (source.worktree_dirty) {
    return unverified('Genesis read the code with uncommitted changes, so its digests may be of code no commit holds.');
  }
  const head = spawnSync('git', ['-C', repo, 'rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], { encoding: 'utf8', timeout: 10_000 });
  const commit = head.status === 0 ? head.stdout.trim() : null;
  if (!commit) return unverified('the project has no commit to compare it with.');
  const paths = Object.keys(files).sort();
  const committed = committedDigests(repo, commit, paths);
  if (!committed) return unverified(`Git could not read the files of commit ${short(commit)}.`, commit);
  const changed = paths.filter((file) => committed.get(file) !== files[file]);
  if (changed.length) {
    const named = changed.slice(0, 5).join(', ');
    return { status: 'stale', commit, warning: `This Map no longer matches the code of commit ${short(commit)}: ${changed.length} of the ${paths.length} files it was read from changed or are gone since Genesis read them (${named}${changed.length > 5 ? ', …' : ''}). Its flows may describe code that is not there anymore. Until the change is first exported, \`spec remap\` can replace it with a Map of this code.` };
  }
  if (source.integrity_status === 'partial') {
    return unverified(`Genesis left out files it would have read, such as one over its size limit (its integrity_status is partial). ${paths.length === 1 ? 'The one file' : `The ${paths.length} files`} it read ${paths.length === 1 ? 'is' : 'are'} unchanged at ${short(commit)}.`, commit);
  }
  return { status: 'verified', warning: null, commit };
}

// The SHA-256 of each path as `commit` stores it, or undefined where the commit
// has no file there; null when Git could not be read. Batches keep the output
// of one Git call bounded.
function committedDigests(repo, commit, paths) {
  const result = new Map();
  for (let start = 0; start < paths.length; start += 500) {
    const chunk = paths.slice(start, start + 500);
    const read = spawnSync('git', ['-C', repo, 'cat-file', '--batch'], {
      input: chunk.map((file) => `${commit}:${file}\n`).join(''), timeout: 120_000, maxBuffer: 1024 * 1024 * 1024,
    });
    if (read.error || read.status !== 0) return null;
    const out = read.stdout;
    let offset = 0;
    for (const file of chunk) {
      const end = out.indexOf(10, offset);
      if (end < 0) return null;
      // `<object> <type> <size>`, then the content; `<name> missing` when the
      // commit has nothing at that path.
      const header = /^[0-9a-f]{40,64} ([a-z]+) (\d+)$/.exec(out.toString('utf8', offset, end));
      offset = end + 1;
      if (!header) continue;
      const size = Number(header[2]);
      if (offset + size > out.length) return null;
      if (header[1] === 'blob') result.set(file, digest(out.subarray(offset, offset + size)));
      offset += size + 1;
    }
  }
  return result;
}

// A Genesis review of a finished change starts from the Map the Spec was
// written against: it carries that Map's entries and flows, so the change
// lands on the same flows on every clone. Null without a Map or a base commit.
// Genesis leaves untracked files out unless told to include them, so new
// modules the evals ran are reviewed only with --include-untracked. Genesis
// compares the base commit with the working tree, so files that were already
// uncommitted when the loop started are listed: their edits from before the
// loop are not part of the change. scope says what the Map covers: project
// for a full map, change_review for the Map of a Genesis change review, whose
// entries hold only the flows that review analyzed (scope_limited), unknown
// for a Map that does not say.
export function genesisReview(repo, name, map, base, { untracked = false, uncommittedAtStart = [] } = {}) {
  if (!map || map.status !== 'available' || !base) return null;
  const copy = mapCopy(name);
  const from = existsSync(path.join(repo, copy)) ? copy : String(map.path).replaceAll('\\', '/');
  const scope = map.mode === 'change' || map.coverage_scope === 'partial' ? 'change_review' : map.mode === 'map' ? 'project' : 'unknown';
  return {
    base, entries_from: from, prepare: ['map', 'prepare', '--base', base, '--entries-from', from, ...(untracked ? ['--include-untracked'] : [])],
    scope, scope_limited: scope === 'change_review',
    ...(scope === 'change_review' ? { scope_note: 'The Spec was written against the Map of a Genesis change review, so a review started from its entries covers only the flows that review analyzed, not the whole project.' }
      : scope === 'unknown' ? { scope_note: 'The Spec\'s Map does not say whether it covers the whole project or a change review.' } : {}),
    ...(uncommittedAtStart.length ? { uncommitted_at_start: uncommittedAtStart } : {}),
  };
}

// What a change records when its Spec is started: the project mode, the code
// as it is at that moment (its commit and, under snapshot, the content digest
// a run would record for it), the Map or why there is none, and a baseline
// not run yet. A baseline recorded on other code than code.snapshot ran on
// code that changed after the requirements were first written down.
export function captureContext(repo, mode, map = null) {
  const state = codeState(repo);
  const { head, changed } = state;
  const workingTree = changed === null ? null : changed.join('\n');
  return {
    version: 1, project_mode: mode,
    code: {
      base_commit: head, working_tree_dirty: workingTree === null ? null : workingTree !== '', captured_at: new Date().toISOString(),
      snapshot: applicationSnapshot(repo, state),
    },
    map: map ?? { status: mode === 'new' ? 'not_applicable' : 'missing', reason: mode === 'new' ? 'new_project' : 'not_provided' },
    baseline: { status: 'not_run', availability: mode === 'new' ? 'no_implementation' : 'unknown' },
  };
}
