// The OS half of NgNativeAudio's players and NgNativeVideo on Windows (the core's audio.h and
// video.h), and `<expo-video>`'s view: each player is a Windows.Media.Playback MediaPlayer, which
// plays a `file:` or `http(s):` source with Windows' own codecs, and the view is WinUI's
// MediaPlayerElement over the player its id names, with Windows' transport controls when
// `nativeControls` is on. Pitch is always kept at another rate (MediaPlayer has no switch for it),
// and full screen and picture in picture are absent.
#pragma once

#include "ngn/audio.h"
#include "ngn/video.h"

#undef GetCurrentTime
#include <winrt/Microsoft.UI.Xaml.Controls.h>

#include <memory>

namespace ngn::winui {

std::shared_ptr<AudioOutput> makeAudioOutput();
std::shared_ptr<VideoOutput> makeVideoOutput();

// `<expo-video>`'s element in a view, and what its props say it shows. On the UI thread.
winrt::Microsoft::UI::Xaml::Controls::MediaPlayerElement makeVideoElement();
void applyVideoElement(const winrt::Microsoft::UI::Xaml::Controls::MediaPlayerElement &element, const VideoViewModel &model);

} // namespace ngn::winui
