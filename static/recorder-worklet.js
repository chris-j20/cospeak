class PcmRecorder extends AudioWorkletProcessor {
  constructor(){super();this.ratio=sampleRate/16000;this.phase=0;this.sum=0;this.frame=new Int16Array(1600);this.index=0;this.port.onmessage=()=>{if(this.index){const tail=this.frame.slice(0,this.index);this.port.postMessage(tail.buffer,[tail.buffer]);this.index=0;}this.port.postMessage({type:'flushed'});};}
  process(inputs){
    const input=inputs[0]?.[0];if(!input)return true;
    for(const sample of input){
      let left=1;
      while(left>1e-8){
        const weight=Math.min(left,this.ratio-this.phase);
        this.sum+=sample*weight;this.phase+=weight;left-=weight;
        if(this.phase>=this.ratio-1e-8){
          this.frame[this.index++]=Math.round(Math.max(-1,Math.min(1,this.sum/this.ratio))*32767);
          this.phase=0;this.sum=0;
          if(this.index===this.frame.length){this.port.postMessage(this.frame.buffer,[this.frame.buffer]);this.frame=new Int16Array(1600);this.index=0;}
        }
      }
    }
    return true;
  }
}
registerProcessor('pcm-recorder',PcmRecorder);
