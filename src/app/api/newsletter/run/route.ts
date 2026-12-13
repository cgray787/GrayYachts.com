import {newsletterEnv} from '@/lib/newsletter/db';
import {runNewsletter} from '@/lib/newsletter/generate';
export async function GET(request:Request) {
 const env=await newsletterEnv();
 if(!env.NEWSLETTER_AUTOMATION_SECRET || request.headers.get('authorization')!==`Bearer ${env.NEWSLETTER_AUTOMATION_SECRET}`) return Response.json({error:'Unauthorized'},{status:401});
 const issues=(await env.NEWSLETTER_DB.prepare('SELECT id,slot,status,title,slug,attempts,email_sent_at,email_id,error,review_feedback,review_revision,images FROM newsletter_issues ORDER BY created_at DESC LIMIT 30').all<{id:string;email_id:string|null}>()).results;
 // Gmail exposes no per-message delivery event to look up, so this reports
 // which provider sent the latest review mail and its message id rather than
 // making a request. The id is the Gmail message id written by sendReview().
 const delivery:unknown=issues[0]?.email_id?{provider:'gmail',message_id:issues[0].email_id}:null;
 return Response.json({reviewTo:env.NEWSLETTER_REVIEW_TO,issues,delivery},{headers:{'cache-control':'no-store'}});
}
export async function POST(request:Request) {
 const env=await newsletterEnv();
 if(!env.NEWSLETTER_AUTOMATION_SECRET || request.headers.get('authorization')!==`Bearer ${env.NEWSLETTER_AUTOMATION_SECRET}`) return Response.json({error:'Unauthorized'},{status:401});
 try {return Response.json(await runNewsletter(env));}
 catch {return Response.json({error:'Newsletter run failed. Check the issue record and Worker logs.'},{status:502});}
}
