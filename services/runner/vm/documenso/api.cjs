// This runs inside the official, networkless application container.
const fs=require('node:fs');
const {token,op,requests}=JSON.parse(fs.readFileSync(0,'utf8'));
const base='http://127.0.0.1:3000/api/v2/';
const valid=/^(folder|envelope)(?:\/(?:[a-zA-Z0-9_-]+)(?:\/[a-zA-Z0-9_-]+)?)?(?:\?[^#]*)?$/;
const scrub=(k,v)=>/token|secret|password|signingUrl|accessCode|directLink/i.test(k)?undefined:v;
async function one({method,path,body,mime}){
  if(!valid.test(path)||!['GET','POST'].includes(method))throw Error('Unsupported operation');
  const route=path.split('?')[0];
  if(method==='GET'){
    if(!/^(folder|envelope|envelope\/envelope_[a-zA-Z0-9_-]+)$/.test(route))throw Error('Unsupported resource');
  }else if(method!=='POST'||!/^(?:(?:folder|envelope)\/(?:create|update|delete)|envelope\/(?:field|recipient)\/(?:create-many|update-many|delete))$/.test(path)){
    throw Error('Unsupported action');
  }
  let headers={Authorization:'Bearer '+token};
  let raw;
  if(body){
    raw=Buffer.from(body,'base64');
    headers['Content-Type']=mime;
  }
  const r=await fetch(base+path,{method,headers,body:raw,redirect:'manual',signal:AbortSignal.timeout(7000)});
  const bytes=await r.text();
  if(bytes.length>160000||bytes.includes(token))throw Error('Invalid response');
  return {status:r.status,data:JSON.parse(bytes)};
}
async function snapshot(){
  const db=new(require('@prisma/client').PrismaClient)();
  try {
    const {teamId}=await db.apiToken.findFirstOrThrow({select:{teamId:true}});
    const folders=await db.folder.findMany({where:{teamId},orderBy:{createdAt:'asc'},take:51});
    const envelopes=await db.envelope.findMany({where:{teamId},orderBy:{createdAt:'asc'},take:21,
      select:{id:true,title:true,type:true,status:true,externalId:true,folderId:true,deletedAt:true,updatedAt:true,createdAt:true,
        documentMeta:{select:{signingOrder:true,subject:true,message:true}},
        recipients:{select:{id:true,name:true,email:true,role:true,signingOrder:true,signingStatus:true},orderBy:{id:'asc'}},
        envelopeItems:{select:{id:true,title:true}},fields:{select:{id:true,type:true,page:true,recipientId:true,positionX:true,positionY:true,width:true,height:true,inserted:true,envelopeItemId:true}}}});
    if(folders.length>50||envelopes.length>20)throw Error('Snapshot limit');
    return {folders,envelopes};
  } finally {await db.$disconnect()}
}
async function main(){
  if(op==='snapshot')return snapshot();
  if(op==='call')return one(requests[0]);
  throw Error('Unsupported request');
}
main().then(value=>{const text=JSON.stringify(value,scrub);if(Buffer.byteLength(text)>60000)throw Error('Output too large');console.log(text)})
      .catch(err=>{console.error('Native application request failed');process.exitCode=1});
