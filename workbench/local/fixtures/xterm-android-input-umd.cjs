// Pinned xterm 6.1.0-beta.304 handlers; MIT license, xterm.js authors.
// Small dependency stubs isolate the actual browser-event state machine.
class Helper {
constructor(textarea){this._textarea=textarea;this._isComposing=false;this._isSendingComposition=false;
this._compositionPosition={start:0,end:0};this._compositionSuffix='';this._dataAlreadySent='';
this._compositionView={textContent:'',classList:{add(){},remove(){}}};
this.sent=[];this._coreService={triggerDataEvent:(data)=>this.sent.push(data)};}
compositionstart(){this._isComposing=!0;const e=this._textarea.selectionStart??this._textarea.value.length,t=this._textarea.selectionEnd??e;this._compositionPosition.start=Math.min(e,t),this._compositionPosition.end=Math.max(e,t),this._compositionSuffix=this._textarea.value.substring(this._compositionPosition.end),this._compositionView.textContent="",this._dataAlreadySent="",this._compositionView.classList.add("active")}compositionupdate(e){this._compositionView.textContent=`‎${e.data}‎`,this.updateCompositionElements(),setTimeout(()=>{const e=this._textarea.selectionEnd??this._textarea.value.length;this._compositionPosition.end=Math.max(this._compositionPosition.start,e)},0)}compositionend(){this._finalizeComposition(!0)}updateCompositionElements(){}
keydown(e){if(this._isComposing||this._isSendingComposition){if(20===e.keyCode||229===e.keyCode)return!1;if(16===e.keyCode||17===e.keyCode||18===e.keyCode)return!1;this._finalizeComposition(!1)}return 229!==e.keyCode||(this._handleAnyTextareaChanges(),!1)}
_finalizeComposition(e){if(this._compositionView.classList.remove("active"),this._isComposing=!1,e){const e={start:this._compositionPosition.start,end:this._compositionPosition.end},t=this._compositionSuffix;this._isSendingComposition=!0,setTimeout(()=>{if(this._isSendingComposition){let i;if(this._isSendingComposition=!1,e.start+=this._dataAlreadySent.length,this._isComposing)i=this._textarea.value.substring(e.start,this._compositionPosition.start);else{const s=this._textarea.value,r=t.length>0&&s.endsWith(t)?s.length-t.length:s.length;i=s.substring(e.start,Math.max(e.start,r))}i.length>0&&this._coreService.triggerDataEvent(i,!0)}},0)}else{this._isSendingComposition=!1;const e=this._textarea.value.substring(this._compositionPosition.start,this._compositionPosition.end);this._coreService.triggerDataEvent(e,!0)}}
_handleAnyTextareaChanges(){if(this._textareaChangeTimer)return;const e=this._textarea.value;this._textareaChangeTimer=window.setTimeout(()=>{if(this._textareaChangeTimer=void 0,!this._isComposing){const t=this._textarea.value,i=t.replace(e,"");this._dataAlreadySent=i,t.length>e.length?this._coreService.triggerDataEvent(i,!0):t.length<e.length?this._coreService.triggerDataEvent("",!0):t.length===e.length&&t!==e&&this._coreService.triggerDataEvent(t,!0)}},0)}
}
const u={CompositionHelper:Helper};
class Terminal {
constructor(textarea){this.textarea=textarea;this._compositionView={};this.disposables=[];
this._register=value=>(this.disposables.push(value),value);
this._instantiationService={createInstance:(Helper,input)=>new Helper(input)};
this._compositionHelper=this._instantiationService.createInstance(u.CompositionHelper,this.textarea,this._compositionView);
this.optionsService={rawOptions:{screenReaderMode:false}};this.coreService=this._compositionHelper._coreService;
this._keyDownSeen=false;this._keyPressHandled=false;}
_inputEvent(e){if(e.data&&"insertText"===e.inputType&&(!e.composed||!this._keyDownSeen)&&!this.optionsService.rawOptions.screenReaderMode){if(this._keyPressHandled)return!1;this._unprocessedDeadKey=!1;const t=e.data;return this.coreService.triggerDataEvent(t,!0),!0}return!1}
keydown(code=229){this._keyDownSeen=true;this._compositionHelper.keydown({keyCode:code});}
keyup(){this._keyDownSeen=false;this._keyPressHandled=false;}
dispose(){for(const item of this.disposables)item.dispose();}
}
