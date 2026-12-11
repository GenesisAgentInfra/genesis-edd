// Provision only a new, empty, networkless development database.
const {PrismaClient} = require('@prisma/client');
const crypto=require('node:crypto');
const db=new PrismaClient();
const make=(prefix)=>prefix+'_'+crypto.randomBytes(12).toString('hex');
async function create(token) {
  return db.$transaction(async (tx)=>{
    const builtins=['deleted-account@127.0.0.1','serviceaccount@127.0.0.1'];
    if(await tx.user.count({where:{email:{notIn:builtins}}}) || await tx.apiToken.count() || await tx.envelope.count()) throw Error('Nonempty test database');
    const user=await tx.user.create({data:{email:'owner@example.test',name:'Test User',emailVerified:new Date()}});
    const defaults=await tx.subscriptionClaim.findMany({where:{name:{equals:'free',mode:'insensitive'}}});
    if(defaults.length!==1) throw Error('No default test settings');
    const basic=defaults[0];
    const spec={id:make('org_claim'),originalSubscriptionClaimId:basic.id};
    for(const k of ['teamCount','memberCount','envelopeItemCount','recipientCount','envelopeContentCount','envelopeContentImageCount','flags','documentRateLimits','documentQuota','emailRateLimits','emailQuota','apiRateLimits','apiQuota']) spec[k]=basic[k];
    const prefs=await tx.organisationGlobalSettings.findFirstOrThrow({select:{emailDocumentSettings:true}});
    const settings=await tx.organisationGlobalSettings.create({data:{id:make('org_setting'),emailDocumentSettings:prefs.emailDocumentSettings}});
    const limits=await tx.organisationClaim.create({data:spec});
    const portal=await tx.organisationAuthenticationPortal.create({data:{id:make('org_sso'),enabled:false}});
    const group=make('org_group');
    const org=await tx.organisation.create({data:{id:make('org'),name:'Development',url:'development',type:'PERSONAL',ownerUserId:user.id,
      organisationGlobalSettingsId:settings.id, organisationClaimId:limits.id, organisationAuthenticationPortalId:portal.id,
      groups:{create:{id:group,type:'INTERNAL_ORGANISATION',organisationRole:'ADMIN'}}}});
    await tx.organisationMember.create({data:{id:make('member'),userId:user.id,organisationId:org.id,
      organisationGroupMembers:{create:{id:make('group_member'),groupId:group}}}});
    const teamSettings=await tx.teamGlobalSettings.create({data:{id:make('team_setting')}});
    const team=await tx.team.create({data:{name:'Development',url:'development',organisationId:org.id,teamGlobalSettingsId:teamSettings.id,
      teamGroups:{create:{id:make('team_group'),organisationGroupId:group,teamRole:'ADMIN'}}}});
    await tx.apiToken.create({data:{name:'Job only',userId:user.id,teamId:team.id,
      expires:new Date(Date.now()+600000),token:crypto.createHash('sha512').update(token).digest('hex')}});
    return {initialized:true};
  },{timeout:5000});
}
const token=require('node:fs').readFileSync(0,'utf8');
create(token).then(result=>console.log(JSON.stringify(result))).catch(err=>{console.error('Initialization failed');process.exitCode=1}).finally(()=>db.$disconnect());
