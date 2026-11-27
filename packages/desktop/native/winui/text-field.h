// A TextInput as a XAML TextBox (or a PasswordBox for secure entry), with React Native's events:
// onChange and onSelectionChange counted by eventCount, onFocus, onBlur, onSubmitEditing on Return
// in a single-line field, and onKeyPress. A controlled value JavaScript sets applies only once it has
// seen every change the user made (controlledTextIsCurrent), as on the other backends, and
// setTextAndSelection likewise.
#pragma once

#include "winui-backend.h"

namespace ngn::winui {

// Makes the field for `d`, a TextInput view, in its element.
void makeTextField(ViewData &d);
// The view's props applied to its field: its text when JavaScript's value is current, placeholder,
// multiline, editable, secure entry, max length and the text's font and colour.
void applyTextFieldProps(ViewData &d);
// focus, blur and setTextAndSelection.
void textFieldCommand(ViewData &d, const std::string &name, const folly::dynamic &args);

} // namespace ngn::winui
