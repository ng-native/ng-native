Pod::Spec.new do |s|
  s.name           = 'BenchMounted'
  s.version        = '1.0.0'
  s.summary        = 'Answers once the main thread has mounted, drawn and committed a change'
  s.author         = ''
  s.homepage       = 'https://github.com/coralogix/ng-native'
  s.platforms      = { :ios => '15.1' }
  s.source         = { git: '' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = '**/*.swift'
end
