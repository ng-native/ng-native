#include "media.h"

#include <winrt/Microsoft.UI.Xaml.Media.h>
#include <winrt/Windows.Foundation.h>
#include <winrt/Windows.Media.Core.h>
#include <winrt/Windows.Media.Playback.h>
#include <winrt/Windows.System.Threading.h>

#include <algorithm>
#include <chrono>
#include <map>
#include <memory>
#include <mutex>
#include <optional>
#include <vector>

namespace ngn::winui {

namespace {

namespace playback = winrt::Windows::Media::Playback;
using winrt::Windows::System::Threading::ThreadPoolTimer;

double secondsOf(winrt::Windows::Foundation::TimeSpan span) {
  return std::chrono::duration<double>(span).count();
}

winrt::Windows::Foundation::TimeSpan spanOf(double seconds) {
  return std::chrono::duration_cast<winrt::Windows::Foundation::TimeSpan>(std::chrono::duration<double>(seconds));
}

// One MediaPlayer and its source, for a track or a video player. Its events come on Windows'
// threads; each load's handlers carry that load's generation, and do nothing once another load or
// the session's end has passed it. Taking a handler off does not wait for one already running, so
// each holds the session while it runs, and its owner ends it with close().
class Session : public std::enable_shared_from_this<Session> {
 public:
  enum class Change { State, Time, Ended };
  using Changed = std::function<void(Change)>;

  Session() {
    player_.AutoPlay(false);
    player_.CommandManager().IsEnabled(false);
  }

  void close() {
    {
      std::lock_guard lock(mutex_);
      ++generation_;
      changed_ = nullptr;
      seeks_.clear();
      stopTicks();
    }
    // Outside the lock: the player may raise its events on this thread as it goes.
    unhook();
    try {
      player_.Close();
    } catch (const winrt::hresult_error &) {
      // Already gone with the process.
    }
  }

  playback::MediaPlayer player() const {
    return player_;
  }

  // `ticks`: what the interval timer sends while the position moves.
  void load(const std::optional<std::string> &uri, Changed changed, Change ticks) {
    uint64_t generation = 0;
    std::vector<std::function<void()>> seeks;
    {
      std::lock_guard lock(mutex_);
      generation = ++generation_;
      stopTicks();
      changed_ = std::move(changed);
      ticks_ = ticks;
      state_ = {};
      seeks.swap(seeks_);
    }
    // The old source's seeks are over, so whoever waits for one hears so, off this thread as send does.
    if (!seeks.empty()) {
      winrt::Windows::System::Threading::ThreadPool::RunAsync([seeks = std::move(seeks)](auto &&) {
        for (const auto &done : seeks) {
          done();
        }
      });
    }
    // Outside the lock: setting the source raises the player's events, on this thread too.
    unhook();
    if (!uri) {
      player_.Source(nullptr);
      return;
    }
    hook(generation);
    try {
      player_.Source(winrt::Windows::Media::Core::MediaSource::CreateFromUri(winrt::Windows::Foundation::Uri(winrt::to_hstring(*uri))));
    } catch (const winrt::hresult_error &e) {
      std::lock_guard lock(mutex_);
      state_.load = VideoState::Load::Failed;
      state_.error = winrt::to_string(e.message());
    }
  }

  VideoState state() {
    std::lock_guard lock(mutex_);
    VideoState state = state_;
    if (state.load == VideoState::Load::Ready) {
      auto session = player_.PlaybackSession();
      state.currentTime = secondsOf(session.Position());
      state.duration = secondsOf(session.NaturalDuration());
      state.bufferedPosition = session.BufferingProgress() * state.duration;
    }
    return state;
  }

  void play(double rate) {
    player_.PlaybackSession().PlaybackRate(rate);
    player_.Play();
  }

  void pause() {
    player_.Pause();
  }

  void seek(double seconds, std::function<void()> done) {
    {
      std::lock_guard lock(mutex_);
      if (state_.load == VideoState::Load::Ready) {
        seeks_.push_back(std::move(done));
        done = nullptr;
      }
    }
    player_.PlaybackSession().Position(spanOf(std::max(0.0, seconds)));
    if (done) {
      done();
    }
  }

  void setRate(double rate) {
    player_.PlaybackSession().PlaybackRate(rate);
  }

  void setVolume(double volume) {
    player_.Volume(volume);
  }

  void setMuted(bool muted) {
    player_.IsMuted(muted);
  }

  void setInterval(double seconds) {
    std::lock_guard lock(mutex_);
    interval_ = seconds;
    stopTicks();
    if (state_.playing) {
      startTicks(generation_);
    }
  }

 private:
  void send(uint64_t generation, Change change) {
    Changed changed;
    {
      std::lock_guard lock(mutex_);
      if (generation != generation_) {
        return;
      }
      changed = changed_;
    }
    // Never on the thread that called in: the core holds its lock while it opens or loads, and the
    // player raises some events on that thread as its source is set.
    if (changed) {
      winrt::Windows::System::Threading::ThreadPool::RunAsync([changed = std::move(changed), change](auto &&) { changed(change); });
    }
  }

  void hook(uint64_t generation) {
    opened_ = player_.MediaOpened([this, weak = weak_from_this(), generation](auto &&, auto &&) {
      auto self = weak.lock();
      if (!self) {
        return;
      }
      {
        std::lock_guard lock(mutex_);
        if (generation != generation_) {
          return;
        }
        state_.load = VideoState::Load::Ready;
      }
      send(generation, Change::State);
    });
    failed_ = player_.MediaFailed([this, weak = weak_from_this(), generation](auto &&, const playback::MediaPlayerFailedEventArgs &args) {
      auto self = weak.lock();
      if (!self) {
        return;
      }
      {
        std::lock_guard lock(mutex_);
        if (generation != generation_) {
          return;
        }
        state_.load = VideoState::Load::Failed;
        state_.error = winrt::to_string(args.ErrorMessage());
        if (state_.error.empty()) {
          state_.error = "Windows could not play the source";
        }
      }
      send(generation, Change::State);
    });
    ended_ = player_.MediaEnded([weak = weak_from_this(), generation](auto &&, auto &&) {
      if (auto self = weak.lock()) {
        self->send(generation, Change::Ended);
      }
    });
    auto session = player_.PlaybackSession();
    stateChanged_ = session.PlaybackStateChanged([this, weak = weak_from_this(), generation](const playback::MediaPlaybackSession &s, auto &&) {
      auto self = weak.lock();
      if (!self) {
        return;
      }
      {
        std::lock_guard lock(mutex_);
        if (generation != generation_) {
          return;
        }
        auto now = s.PlaybackState();
        state_.playing = now == playback::MediaPlaybackState::Playing;
        state_.buffering = now == playback::MediaPlaybackState::Buffering || now == playback::MediaPlaybackState::Opening;
        stopTicks();
        if (state_.playing) {
          startTicks(generation);
        }
      }
      send(generation, Change::State);
    });
    seeked_ = session.SeekCompleted([this, weak = weak_from_this(), generation](auto &&, auto &&) {
      auto self = weak.lock();
      if (!self) {
        return;
      }
      std::vector<std::function<void()>> done;
      {
        std::lock_guard lock(mutex_);
        if (generation != generation_) {
          return;
        }
        done.swap(seeks_);
      }
      for (auto &one : done) {
        one();
      }
    });
  }

  void unhook() {
    if (opened_) {
      player_.MediaOpened(opened_);
      player_.MediaFailed(failed_);
      player_.MediaEnded(ended_);
      auto session = player_.PlaybackSession();
      session.PlaybackStateChanged(stateChanged_);
      session.SeekCompleted(seeked_);
      opened_ = {};
    }
  }

  // Under the mutex.
  void startTicks(uint64_t generation) {
    if (interval_ <= 0) {
      return;
    }
    Change ticks = ticks_;
    timer_ = ThreadPoolTimer::CreatePeriodicTimer(
        [weak = weak_from_this(), generation, ticks](auto &&) {
          if (auto self = weak.lock()) {
            self->send(generation, ticks);
          }
        },
        spanOf(interval_));
  }

  void stopTicks() {
    if (timer_) {
      timer_.Cancel();
      timer_ = nullptr;
    }
  }

  playback::MediaPlayer player_;
  std::mutex mutex_;
  uint64_t generation_{0};
  Changed changed_;
  Change ticks_{Change::State};
  double interval_{0};
  VideoState state_;
  std::vector<std::function<void()>> seeks_;
  ThreadPoolTimer timer_{nullptr};
  winrt::event_token opened_{}, failed_{}, ended_{}, stateChanged_{}, seeked_{};
};

class WindowsTrack final : public AudioTrack {
 public:
  WindowsTrack(const std::string &uri, double interval, std::function<void(AudioOutput::Change)> changed) {
    session_->setInterval(interval > 0 ? interval : 0.5);
    session_->load(uri, [changed = std::move(changed)](Session::Change change) {
      changed(change == Session::Change::Ended ? AudioOutput::Change::Ended : AudioOutput::Change::State);
    }, Session::Change::State);
  }
  ~WindowsTrack() override {
    session_->close();
  }

  TrackState state() override {
    auto video = session_->state();
    TrackState state;
    state.load = video.load == VideoState::Load::Ready    ? TrackState::Load::Ready
                 : video.load == VideoState::Load::Failed ? TrackState::Load::Failed
                                                          : TrackState::Load::Loading;
    state.error = video.error;
    state.playing = video.playing;
    state.buffering = video.buffering;
    state.currentTime = video.currentTime;
    state.duration = video.duration;
    return state;
  }
  void play(double rate) override {
    session_->play(rate);
  }
  void pause() override {
    session_->pause();
  }
  void seek(double seconds, std::function<void()> done) override {
    session_->seek(seconds, std::move(done));
  }
  void setRate(double rate) override {
    session_->setRate(rate);
  }
  void setVolume(double volume) override {
    session_->setVolume(volume);
  }

 private:
  std::shared_ptr<Session> session_ = std::make_shared<Session>();
};

class WindowsAudioOutput final : public AudioOutput {
 public:
  std::unique_ptr<AudioTrack> open(const std::string &uri, double interval, std::function<void(Change)> changed) override {
    return std::make_unique<WindowsTrack>(uri, interval, std::move(changed));
  }
};

// The players the views find by id, while they live.
std::mutex gPlayersMutex;
std::map<int, playback::MediaPlayer> gPlayers;

class WindowsVideo final : public VideoPlayback {
 public:
  explicit WindowsVideo(int id) : id_(id) {
    std::lock_guard lock(gPlayersMutex);
    gPlayers.insert_or_assign(id_, session_->player());
  }
  ~WindowsVideo() override {
    {
      std::lock_guard lock(gPlayersMutex);
      gPlayers.erase(id_);
    }
    session_->close();
  }

  void load(const std::optional<std::string> &uri, std::function<void(Change)> changed) override {
    session_->load(uri, [changed = std::move(changed)](Session::Change change) {
      changed(change == Session::Change::Ended ? Change::Ended : change == Session::Change::Time ? Change::Time : Change::State);
    }, Session::Change::Time);
  }
  VideoState state() override {
    return session_->state();
  }
  void play(double rate) override {
    session_->play(rate);
  }
  void pause() override {
    session_->pause();
  }
  void seek(double seconds, std::function<void()> done) override {
    session_->seek(seconds, std::move(done));
  }
  void setRate(double rate) override {
    session_->setRate(rate);
  }
  void setVolume(double volume) override {
    session_->setVolume(volume);
  }
  void setMuted(bool muted) override {
    session_->setMuted(muted);
  }
  void setPreservesPitch(bool) override {}
  void setTimeUpdates(double interval) override {
    session_->setInterval(interval);
  }

 private:
  int id_;
  std::shared_ptr<Session> session_ = std::make_shared<Session>();
};

class WindowsVideoOutput final : public VideoOutput {
 public:
  std::unique_ptr<VideoPlayback> make(int id) override {
    return std::make_unique<WindowsVideo>(id);
  }
};

} // namespace

std::shared_ptr<AudioOutput> makeAudioOutput() {
  return std::make_shared<WindowsAudioOutput>();
}

std::shared_ptr<VideoOutput> makeVideoOutput() {
  return std::make_shared<WindowsVideoOutput>();
}

winrt::Microsoft::UI::Xaml::Controls::MediaPlayerElement makeVideoElement() {
  winrt::Microsoft::UI::Xaml::Controls::MediaPlayerElement element;
  element.AutoPlay(false);
  return element;
}

void applyVideoElement(const winrt::Microsoft::UI::Xaml::Controls::MediaPlayerElement &element, const VideoViewModel &model) {
  playback::MediaPlayer player{nullptr};
  if (model.player) {
    std::lock_guard lock(gPlayersMutex);
    if (auto it = gPlayers.find(*model.player); it != gPlayers.end()) {
      player = it->second;
    }
  }
  if (element.MediaPlayer() != player) {
    element.SetMediaPlayer(player);
  }
  element.AreTransportControlsEnabled(model.nativeControls);
  namespace media = winrt::Microsoft::UI::Xaml::Media;
  element.Stretch(model.contentFit == VideoViewModel::Fit::Cover  ? media::Stretch::UniformToFill
                  : model.contentFit == VideoViewModel::Fit::Fill ? media::Stretch::Fill
                                                                  : media::Stretch::Uniform);
}

} // namespace ngn::winui
