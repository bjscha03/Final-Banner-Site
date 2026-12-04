// Keep legacy agent suites isolated now that queuing also needs checkout's DB.
import {decide as realDecide} from '../store.mjs';
import {dispatch as realDispatch} from '../dispatch.mjs';
import {routeApproval as realApproval} from '../automation.mjs';
import {runWorker as realWorker} from '../worker.mjs';
export const decide=(sql,id,decision,note,actor,options={})=>realDecide(sql,id,decision,note,actor,{promoSql:sql,...options});
export const dispatch=(sql,env,token,options={})=>realDispatch(sql,env,token,{promoSql:sql,...options});
export const routeApproval=(sql,message,settings,env,options={})=>realApproval(sql,message,settings,env,{promoSql:sql,...options});
export const runWorker=(env,options={})=>realWorker(env,{promoSql:options.sql,...options});
