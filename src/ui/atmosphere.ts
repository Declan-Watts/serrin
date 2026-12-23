// The dial stays sharp and interactive over a separate, lower-resolution surface.
import * as T from 'three'
import { clamp } from './dom'

export type Atmosphere = 'heat' | 'cool' | 'fan' | 'dry' | 'auto' | 'off';
const modes: Atmosphere[] = ['heat','cool','fan','dry','auto','off']
function buildSurface() {
  const canvas = document.createElement('canvas')
  if (!canvas.getContext('webgl2', {alpha:false, depth:false, antialias:false})) return null
  const renderer = new T.WebGLRenderer({canvas,alpha:false,depth:false,antialias:false})
  canvas.className = 'climate-air'
  canvas.setAttribute('aria-hidden','true')
  const scene = new T.Scene(), camera = new T.Camera()
  let seed = 5374
  const random = () => ((seed = (Math.imul(seed,1664525)+1013904223)>>>0)/4294967296)
  // Stable noise and branched ice needles. Build once, then grow the rim
  // in the shader as the set point falls. No downloaded imagery.
  const noise = new T.DataTexture(Uint8Array.from({length:256*256},()=>256*random()),256,256,T.RedFormat)
  noise.magFilter=noise.minFilter=T.LinearFilter
  noise.wrapS=noise.wrapT=T.RepeatWrapping
  noise.needsUpdate=true
  const plate=document.createElement('canvas')
  plate.width=1024;plate.height=768
  const c=plate.getContext('2d')!
  c.fillStyle='#000';c.fillRect(0,0,1024,768)
  c.globalCompositeOperation='lighter'
  function needle(x:number,y:number,a:number,l:number,b:number): void{
    const dx=Math.cos(a)*l,dy=Math.sin(a)*l
    c.moveTo(x,y);c.lineTo(x+dx,y+dy)
    for(let i=0;i<b;i++){
      const t=.22+.62*random()
      needle(x+t*dx,y+t*dy,a+(i%2?1:-1)*(1.02+random()*.1),l*(1-t)*(.3+.44*random()),0)
    }
  }
  for(let i=0;i<5100;i++){
    const x=random()*1024,y=random()*768
    if(Math.hypot((x-512)/535,(y-394)/435)<.53)continue
    c.lineWidth=.38+random()*1.2;c.strokeStyle='rgba(255,255,255,'+(.04+random()*.34)+')'
    c.beginPath()
    const a=4*random(),l=8+random()**3*57
    for(let k=0;k<3;k++)needle(x,y,a+k*2.094,l*random(),7)
    c.stroke()
  }
  const ice=new T.CanvasTexture(plate)
  const weights=modes.map(()=>0)
  const uniforms={
    seedTex:{value:noise},iceTex:{value:ice},phase:{value:0},
    power:{value:.6},balance:{value:.5},mixes:{value:weights},
    size:{value:new T.Vector2()},ratio:{value:1}
  }
  const background = new T.ShaderMaterial({
    depthTest:false,depthWrite:false,uniforms,
    vertexShader:`varying vec2 p;
      void main(){p=uv;gl_Position=vec4(position.xy,0.,1.);}`,
    fragmentShader:`varying vec2 p;
    uniform float phase, power, balance, mixes[6];
    uniform sampler2D seedTex,iceTex;
    uniform vec2 size;
    float n(vec2 q){
      vec2 i=floor(q),f=fract(q);
      return texture2D(seedTex,(i+f*f*(3.-2.*f)+.5)/256.).r;
    }
    float mist(vec2 q){
      mat2 r=mat2(1.7,1.3,-1.3,1.7);
      return .58*n(q)+.26*n(r*q)+.11*n(r*r*q)+.05*n(r*r*r*q);
    }
    // Beads on glass, with a slowly draining lower edge and a small glint.
    float bead(vec2 q,float t){
      vec2 id=floor(q);
      float s=n(id*7.21);
      vec2 d=fract(q)-.5+vec2(.22*sin(s*69.),.23*cos(s*65.+t));
      d.y*=.93-.25*s;
      float radius=.06+.165*s;
      d/=radius;
      return (1.-smoothstep(.87,1.,length(d)))*
        (.105+.17*d.y+.43*exp(-28.*dot(d-vec2(-.33,.46),d-vec2(-.33,.46)))+.11*smoothstep(.57,.97,length(d)));
    }
    void main(){
      vec2 u=p-.5, q=u*vec2(size.x/size.y,1.);
      float t=phase, rim=length(u*vec2(1.85,1.65));
      float edge=smoothstep(.27,.85,rim);
      float vapor=mist(q*3.8+vec2(.07*t,-.19*t));
      float lamp=exp(-3.9*dot(u-vec2(.11,.29),u-vec2(.11,.29)));
      vec3 col=vec3(0.);
      if(mixes[0]>.0001){
        vec2 f=q*vec2(6.,2.3)-vec2(.07,.45)*t;
        f.x+=1.7*vapor+.39*sin(q.y*6.+t*.6);
        float plume=mist(f);
        float heat=.23*lamp+(.21+.3*power)*p.y+.24*plume+.2*vapor-.2*rim;
        vec3 amber=mix(vec3(.066,.093,.124),vec3(.75,.346,.15),max(.0,heat));
        amber+=vec3(.27,.096,.018)*pow(plume,3.)*smoothstep(.02,.51,p.y);
        amber+=vec3(.22,.095,.036)*exp(-22.*abs(u.x+.28+.07*vapor))*plume*lamp;
        col+=mixes[0]*amber;
      }
      if(mixes[1]>.0001){
        vec3 water=mix(vec3(.052,.12,.16),vec3(.276,.568,.68),.7*p.y+.29*lamp+.12*vapor);
        float crystal=texture2D(iceTex,p).r;
        float grain=mist(q*24.);
        float border=rim+.24*(grain-.5)+.24*(mist(q*7.)-.5)+.22*power;
        float frost=smoothstep(.81,1.13,border+.11*crystal);
        float veil=smoothstep(.65,1.21,border)*(.08+.22*vapor);
        float flint=pow(n(q*275.),13.)*(.45+.4*sin(1.1*t+q.x*25.));
        float opacity=veil+frost*(.03+.3*grain+.8*crystal+flint);
        opacity*=smoothstep(.0,.42,p.y)*(.51+.49*(1.-smoothstep(.82,1.,p.y)));
        col+=mixes[1]*mix(water,vec3(.91,.99,1.),min(.94,opacity));
      }
      if(mixes[2]>.0001){
        vec3 wind=mix(vec3(.056,.15,.18),vec3(.204,.54,.49),p.y*.64+.29*vapor+.24*lamp);
        float bend=q.y+.09*sin(5.*q.x-.85*t+q.y*6.)+.04*sin(8.*q.x+t);
        float light=mist(vec2(q.x*2.-t,bend*16.));
        float lines=pow(.5+.5*cos(200.*bend),15.)*smoothstep(.42,.8,light);
        wind+=vec3(.48,.9,.79)*(lines*.42+.16*pow(light,3.))*(.17+.83*edge);
        col+=mixes[2]*wind;
      }
      if(mixes[3]>.0001){
        float drops=bead(q*14.,.65*t)+.52*bead(q*34.,.7*t)+.24*bead(q*74.,.85*t);
        vec3 glass=mix(vec3(.077,.13,.18),vec3(.36,.53,.69),p.y*.61+.37*vapor+.23*lamp);
        col+=mixes[3]*(glass+vec3(.72,.93,1.)*drops*edge);
      }
      if(mixes[4]>.0001){
        float split=smoothstep(-.24,.24,u.x+.42*(balance-.5)+.28*(vapor-.5)+.14*sin(5.*u.y+.51*t));
        vec3 glint=mix(vec3(.23,.61,.75),vec3(.93,.46,.25),split);
        col+=mixes[4]*mix(vec3(.08,.11,.17),glint,.44*p.y+.3*vapor+.14*lamp);
      }
      col+=mixes[5]*mix(vec3(.085,.116,.15),vec3(.31,.36,.39),p.y*.66+.36*lamp);
      col*=.89+.11*smoothstep(.22,.49,rim);
      col+=(texture2D(seedTex,gl_FragCoord.xy/256.).r-.5)*.026;
      gl_FragColor=vec4(col,1.);
    }`
  })
  const quad=new T.Mesh(new T.PlaneGeometry(2,2),background)
  quad.frustumCulled=false;scene.add(quad)

  const dots=new T.BufferGeometry()
  dots.setAttribute('position',new T.Float32BufferAttribute(Array.from({length:126*3},random),3))
  const material=new T.ShaderMaterial({
    uniforms,transparent:true,depthWrite:false,depthTest:false,blending:T.AdditiveBlending,
    vertexShader:`uniform float phase,power,ratio,mixes[6];
      varying float a,turn,type,big;
      void main(){
        float z=position.z;
        float t=phase*(.029+.074*z),x=position.x,y=position.y;
        float s=step(42.,float(gl_VertexID));
        type=s;big=step(.82,z);
        turn=6.28*z+phase*(position.x-.5)*.84;
        y=fract(y+mix(t,-t,s));
        x+=.045*sin(3.*turn+y*5.)+.017*sin(phase*.84+z*45.);
        a=mix(mixes[0],mixes[1],s)*(.55+.44*sin(z*29.+phase*(.3+z)));
        a*=smoothstep(.0,.21,min(y,1.-y))*smoothstep(.135,.34,length(vec2(x-.5,y-.5)));
        a*=.41+.65*power;
        gl_Position=vec4(vec2(x,y)*2.-1.,0.,1.);
        gl_PointSize=ratio*mix(7.+23.*z,z>.82?11.+10.*z:2.+z*7.,s);
      }`,
    fragmentShader:`varying float a,turn,type,big;
      void main(){
        vec2 q=gl_PointCoord*2.-1.;
        float r=length(q);
        if(r>1.||a<.001)discard;
        if(type<.5){
          float fire=exp(-6.5*r*r)*.46+exp(-165.*r*r);
          gl_FragColor=vec4(vec3(1.,.54,.22)+vec3(0.,.41,.5)*exp(-100.*r*r),a*fire);
        }else{
          float ang=mod(atan(q.y,q.x)+turn+.523599,1.047198)-.523599;
          vec2 b=vec2(cos(ang),abs(sin(ang)))*r;
          float d=min(b.y,abs(b.x-b.y-.48)*.71);
          float flake=(1.-smoothstep(.014,.086,d))*(1.-smoothstep(.7,.98,r));
          float point=exp(-5.5*r*r);
          float shape=mix(point,flake+.21*point,big);
          gl_FragColor=vec4(.73,.94,1.,a*shape);
        }
      }`
  })
  const particles=new T.Points(dots,material)
  particles.frustumCulled=false;scene.add(particles)
  return {canvas, renderer, uniforms, weights, draw: () => renderer.render(scene,camera)}
}

// Each dashboard document has one climate panel. Keep its textures across visits.
let cached: ReturnType<typeof buildSurface> | undefined;

export function atmosphere(card: HTMLElement) {
  if (cached === undefined) {
    try { cached = buildSurface(); } catch { cached = null; }
  }
  const surface = cached;
  // The CSS background still reflects the selected mode without WebGL.
  if (!surface) return;
  const {canvas, renderer, uniforms, weights, draw} = surface;
  card.prepend(canvas);
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  const events = new AbortController();
  const {signal} = events;
  let frame = 0, last = 0, mode = -1, intensity = 0, balance = .5, speed = 1, visible = true;
  function schedule() {
    if (!frame && visible && !document.hidden && !signal.aborted) frame = requestAnimationFrame(tick);
  }
  function tick(now: number) {
    frame = 0;
    if (!visible || document.hidden || !canvas.isConnected || !canvas.clientWidth) return;
    const dt = Math.min(.05, (now - last) / 1000);
    last = now;
    const ease = motion.matches ? 1 : 1 - Math.exp(-7.8 * dt);
    let changing = false;
    function approach(value: number, goal: number) {
      if (Math.abs(goal - value) < .001) return goal;
      changing = true;
      return value + (goal - value) * ease;
    }
    for (let i = 0; i < modes.length; i++) weights[i] = approach(weights[i], Number(i === mode));
    uniforms.power.value = approach(uniforms.power.value, intensity);
    uniforms.balance.value = approach(uniforms.balance.value, balance);
    if (!motion.matches) uniforms.phase.value += dt * speed;
    draw();
    if (!motion.matches && (modes[mode] !== 'off' || changing)) schedule();
  }
  function resize() {
    const w = card.clientWidth, h = card.clientHeight;
    if (!w || !h) return;
    const ratio = Math.min(devicePixelRatio, 2, Math.sqrt(460000 / (w*h)));
    if (canvas.width === Math.floor(w * ratio) && canvas.height === Math.floor(h * ratio)) return;
    renderer.setDrawingBufferSize(w, h, ratio);
    uniforms.size.value.set(w, h);
    uniforms.ratio.value = ratio * Math.min(1.2, h / 410);
    draw();
    schedule();
  }
  const observer = new ResizeObserver(resize);
  const viewport = new IntersectionObserver(entries => { visible = entries.at(-1)!.isIntersecting; schedule(); });
  observer.observe(card);
  viewport.observe(card);
  document.addEventListener('visibilitychange', schedule, {signal});
  motion.addEventListener('change', schedule, {signal});
  canvas.addEventListener('webglcontextrestored', schedule, {signal});
  return {
    update(next: Atmosphere, set: number, inside: number, rate: number) {
      const first = mode < 0;
      mode = modes.indexOf(next);
      intensity = clamp(next === 'cool' ? (27 - set) / 11 : (set - 16) / 14, .12, 1);
      balance = clamp(.5 + (set - inside) / 6, 0, 1);
      speed = rate;
      if (first) {
        weights.forEach((_, i) => weights[i] = Number(i === mode));
        uniforms.power.value = intensity;
        uniforms.balance.value = balance;
        resize();
      }
      schedule();
    },
    dispose() {
      events.abort();
      cancelAnimationFrame(frame);
      observer.disconnect();
      viewport.disconnect();
      canvas.remove();
    },
  };
}
