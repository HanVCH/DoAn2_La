import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import { csrfGuard,createRateLimiter,accountLimit } from '../middleware/security.js';
import { ApiError,reply } from '../middleware/errors.js';
import { createOnboardingService,onboardingRedirect } from '../services/onboarding.js';

export function createOnboardingRouter(dependencies) {
  const { db,config } = dependencies;
  const service = createOnboardingService(dependencies), router = Router(), limiter = createRateLimiter();
  router.use(['/onboarding','/api/onboarding'],(_request,response,next)=>{response.set({'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff'});next();});
  // Old email links must not provide an alternate path around six-digit OTP entry.
  const oldEmailLink = (_request,response)=>response.status(400).render('verify-email',{
    token:'',verified:false,message:'Email xác thực hiện dùng mã OTP 6 chữ số. Vui lòng đăng nhập và yêu cầu mã mới.',
  });
  router.get('/onboarding/verify-email',limiter.middleware('email-link-page',60,15*60000),oldEmailLink);
  router.post('/onboarding/verify-email',csrfGuard(config),limiter.middleware('email-link-confirm',30,15*60000),oldEmailLink);
  router.get('/onboarding',requireAuth(db,{page:true}),async(request,response)=>{
    const state = await service.state(request.authUser.id);
    if (!state.needs_onboarding) return response.redirect(config.homePath);
    response.render('onboarding',{state});
  });
  router.use('/api/onboarding',requireAuth(db));
  router.use('/api/onboarding',(request,response,next)=>{
    if (request.method === 'GET') return next();
    csrfGuard(config)(request,response,next);
  });
  router.get('/api/onboarding',async(request,response)=>reply(response,200,'ONBOARDING_STATE','Thông tin thiết lập của bạn.',await service.state(request.authUser.id)));
  router.put('/api/onboarding/profile',limiter.middleware('profile',30,15*60000),async(request,response)=>reply(response,200,'ONBOARDING_PROFILE_SAVED','Đã lưu thông tin. Hãy xác thực liên hệ và bấm Hoàn tất.',await service.saveProfile(request.authUser.id,request.body || {})));
  router.post('/api/onboarding/verification/send',limiter.middleware('otp-send',15,15*60000),async(request,response)=>{
    const result = await service.send(request.authUser.id,request.body?.channel);
    return reply(response,200,'VERIFY_CODE_SENT','Đã gửi mã xác thực. Mã có hiệu lực 5 phút.',result);
  });
  router.post('/api/onboarding/verification/confirm',limiter.middleware('otp-confirm',60,15*60000),async(request,response)=>{
    accountLimit(limiter,response,`otp-confirm-user:${request.authUser.id}`,30,15*60000);
    return reply(response,200,'VERIFY_SUCCESS','Xác thực liên hệ thành công.',await service.confirm(request.authUser.id,request.body || {}));
  });
  router.post('/api/onboarding/complete',limiter.middleware('onboarding-complete',30,15*60000),async(request,response)=>{
    const state = await service.complete(request.authUser.id);
    if (state.needs_onboarding) throw new ApiError(403,'ONBOARDING_REQUIRED','Thông tin liên hệ vừa thay đổi. Vui lòng kiểm tra lại.',state,'/onboarding');
    return reply(response,200,'ONBOARDING_COMPLETED','Đã hoàn tất thiết lập. Chào mừng bạn đến với LÁ!',state,onboardingRedirect(config,state));
  });
  return router;
}
