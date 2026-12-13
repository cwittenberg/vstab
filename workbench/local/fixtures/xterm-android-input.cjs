// Pinned xterm 6.1.0-beta.304 handlers; MIT license, xterm.js authors.
// Small dependency stubs isolate the actual browser-event state machine.
class Helper {
constructor(textarea){this._textarea=textarea;this._isComposing=false;this._isSendingComposition=false;
this._compositionPosition={start:0,end:0};this._compositionSuffix='';this._dataAlreadySent='';
this._compositionView={textContent:'',classList:{add(){},remove(){}}};
this.sent=[];this._coreService={triggerDataEvent:(data)=>this.sent.push(data)};}
compositionstart(){this._isComposing=!0;let i=this._textarea.selectionStart??this._textarea.value.length,e=this._textarea.selectionEnd??i;this._compositionPosition.start=Math.min(i,e),this._compositionPosition.end=Math.max(i,e),this._compositionSuffix=this._textarea.value.substring(this._compositionPosition.end),this._compositionView.textContent="",this._dataAlreadySent="",this._compositionView.classList.add("active")}
compositionupdate(i){this._compositionView.textContent=`\u200E${i.data}\u200E`,this.updateCompositionElements(),setTimeout(()=>{let e=this._textarea.selectionEnd??this._textarea.value.length;this._compositionPosition.end=Math.max(this._compositionPosition.start,e)},0)}compositionend(){this._finalizeComposition(!0)}updateCompositionElements(){}
keydown(i){if(this._isComposing||this._isSendingComposition){if(i.keyCode===20||i.keyCode===229||i.keyCode===16||i.keyCode===17||i.keyCode===18)return!1;this._finalizeComposition(!1)}return i.keyCode===229?(this._handleAnyTextareaChanges(),!1):!0}
_finalizeComposition(i){if(this._compositionView.classList.remove("active"),this._isComposing=!1,i){let e={start:this._compositionPosition.start,end:this._compositionPosition.end},t=this._compositionSuffix;this._isSendingComposition=!0,setTimeout(()=>{if(this._isSendingComposition){this._isSendingComposition=!1;let r;if(e.start+=this._dataAlreadySent.length,this._isComposing)r=this._textarea.value.substring(e.start,this._compositionPosition.start);else{let s=this._textarea.value,o=t.length>0&&s.endsWith(t)?s.length-t.length:s.length;r=s.substring(e.start,Math.max(e.start,o))}r.length>0&&this._coreService.triggerDataEvent(r,!0)}},0)}else{this._isSendingComposition=!1;let e=this._textarea.value.substring(this._compositionPosition.start,this._compositionPosition.end);this._coreService.triggerDataEvent(e,!0)}}
_handleAnyTextareaChanges(){if(this._textareaChangeTimer)return;let i=this._textarea.value;this._textareaChangeTimer=window.setTimeout(()=>{if(this._textareaChangeTimer=void 0,!this._isComposing){let e=this._textarea.value,t=e.replace(i,"");this._dataAlreadySent=t,e.length>i.length?this._coreService.triggerDataEvent(t,!0):e.length<i.length?this._coreService.triggerDataEvent("\x7F",!0):e.length===i.length&&e!==i&&this._coreService.triggerDataEvent(e,!0)}},0)}
}
const ft=Helper;
class Terminal {
constructor(textarea){this.textarea=textarea;this._compositionView={};this.disposables=[];
this._register=value=>(this.disposables.push(value),value);
this._instantiationService={createInstance:(Helper,input)=>new Helper(input)};
this._compositionHelper=this._instantiationService.createInstance(ft,this.textarea,this._compositionView);
this.optionsService={rawOptions:{screenReaderMode:false}};this.coreService=this._compositionHelper._coreService;
this._keyDownSeen=false;this._keyPressHandled=false;}
_inputEvent(e){if(e.data&&e.inputType==="insertText"&&(!e.composed||!this._keyDownSeen)&&!this.optionsService.rawOptions.screenReaderMode){if(this._keyPressHandled)return!1;this._unprocessedDeadKey=!1;let t=e.data;return this.coreService.triggerDataEvent(t,!0),!0}return!1}
keydown(code=229){this._keyDownSeen=true;this._compositionHelper.keydown({keyCode:code});}
keyup(){this._keyDownSeen=false;this._keyPressHandled=false;}
dispose(){for(const item of this.disposables)item.dispose();}
}
