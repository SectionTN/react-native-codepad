#import <React/RCTViewComponentView.h>

// Nitro declares the component class inside its generated .mm, so this file restates the interface.
@interface HybridCodeEditorViewComponent : RCTViewComponentView
@end

@protocol CodepadCommandTarget
- (BOOL)codepadReceiveCommand:(NSString *)command;
@end

@implementation HybridCodeEditorViewComponent (Commands)

// React Native sends focus and blur to a registered text field: the editor's text input takes them, not this wrapper.
- (void)handleCommand:(const NSString *)commandName args:(const NSArray *)args
{
  id target = self.contentView;
  if ([target respondsToSelector:@selector(codepadReceiveCommand:)] &&
      [(id<CodepadCommandTarget>)target codepadReceiveCommand:(NSString *)commandName]) {
    return;
  }
  [super handleCommand:commandName args:args];
}

@end
