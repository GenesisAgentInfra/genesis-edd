// Static contradictions in the synthetic world, not an attempt to interpret
// future API calls. Deliberately never print seed data in a diagnostic.
const array = value => Array.isArray(value) ? value : [];
const id = value => typeof value === 'string' ? value.replaceAll('-', '') : '';

export function seedProblems(world, actions) {
  const errors = new Map();
  const issue = (service, reason) => errors.set(reason, { service, code: 'twin_seed_invalid', reason });
  const notion = world.notion;
  if (notion) {
    const index = name => {
      const rows = array(notion[name]);
      const map = new Map(rows.map(row => [id(row?.id), row]));
      if (map.has('') || rows.length !== map.size) issue('notion', `${name} requires unique, non-empty IDs.`);
      return map;
    };
    const databases = index('databases'), sources = index('data_sources');
    for (const row of [...index('pages').values(), ...sources.values()]) {
      const parent = row?.parent;
      if (!parent) continue;
      const db = id(parent.database_id), source = id(parent.data_source_id);
      if (db && !databases.has(db)) issue('notion', 'Seed the database referenced by the page or data source.');
      if (source && !sources.has(source)) issue('notion', 'Seed the data source referenced by the page.');
      const owner = id(sources.get(source)?.parent?.database_id);
      if (owner && db && owner !== db) issue('notion', 'Page and data source reference different databases.');
    }
    for (const [db, row] of databases) for (const link of array(row?.data_sources)) {
      const source = sources.get(id(link?.id));
      if (!source || id(source.parent?.database_id) !== db) issue('notion', 'Database and data source links must agree in both directions.');
    }
  }
  const slack = world.slack;
  for (const action of actions) {
    if (!slack || action?.service !== 'slack' || action.path !== '/chat.postMessage' || !action.actor) continue;
    const bot = slack.identity?.[0]?.user_id ?? 'U0GENBOT01';
    const users = array(slack.users).filter(row => row?.id === action.actor);
    if (users.length !== 1 || [bot, 'U0GENBOT01', 'B0GENBOT01', 'USLACKBOT'].includes(action.actor) ||
        ['deleted', 'is_bot', 'is_app_user', 'is_agentforce_bot', 'is_invited_user', 'is_forgotten', 'is_profile_only_user'].some(k => users[0][k])) {
      issue('slack', 'External posts require one active human actor distinct from the application.');
    }
    if (typeof action.body?.channel !== 'string') continue; // resolved by the provider at delivery
    const channels = array(slack.channels).filter(row => row?.id === action.body.channel);
    const channel = channels[0], members = array(channel?.members);
    if (channels.length !== 1 || channel.is_archived || channel.is_member === false ||
        !members.includes(bot) || !members.includes(action.actor) || members.some(m => typeof m !== 'string' || !m) ||
        new Set(members).size !== members.length) {
      issue('slack', 'Seed one active channel with members including the application and external actor; is_member alone is insufficient.');
    }
  }
  return [...errors.values()];
}
