#!/usr/bin/env bash
source "$(dirname "$0")/common.sh"
require_floci
require_local_kubeconfig
[[ -s "$KUBECONFIG" ]] || exit 1
k -n clearledger get pods
k -n clearledger exec deployment/server -- node -e "fetch('http://127.0.0.1:3000/api/health').then(async r=>{if(!r.ok)throw Error('API not ready');console.log(await r.json())}).catch(e=>{console.error(e.message);process.exit(1)})"
k -n clearledger exec deployment/server -- node dist/smoke-queue.js
# Real S3 proof CRUD through the same endpoint and credentials used by the app.
k -n clearledger exec deployment/server -- node -e 'const {S3Client,PutObjectCommand,GetObjectCommand,DeleteObjectCommand}=require("@aws-sdk/client-s3");const c=new S3Client({region:process.env.AWS_REGION,endpoint:process.env.PROOF_S3_ENDPOINT,forcePathStyle:true});const Bucket=process.env.PROOF_S3_BUCKET,Key="smoke/"+require("node:crypto").randomUUID();(async()=>{try{await c.send(new PutObjectCommand({Bucket,Key,Body:"ok"}));const r=await c.send(new GetObjectCommand({Bucket,Key}));if(await r.Body.transformToString()!=="ok")throw Error("S3 mismatch");console.log("S3 proof storage ready")}finally{await c.send(new DeleteObjectCommand({Bucket,Key}))}})().catch(e=>{console.error(e.message);process.exit(1)})'
