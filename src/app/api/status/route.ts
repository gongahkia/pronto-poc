import {NextResponse} from 'next/server';
import {getServiceStatus} from '@/lib/service-status';
import {privatePilotEnabled} from '@/lib/pilot-policy';
export const dynamic='force-dynamic';
export async function GET(){
 const report=await getServiceStatus();
 const environment=process.env.PRONTO_ENVIRONMENT;
 const pilot=privatePilotEnabled()&&(environment==='staging'||environment==='production')
  ? {environment,setupMode:environment==='staging'&&process.env.PRONTO_PILOT_STAGING_SETUP==='1'}
  : undefined;
 return NextResponse.json({...report,pilot},{status:report.status==='operational'?200:503,headers:{'Cache-Control':'no-store'}});
}
