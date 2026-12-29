Pod::Spec.new do |s|
  s.name = 'RubatoVideo'
  s.version = '1.0.0'
  s.summary = 'Make a smaller video copy when requested in the composer.'
  s.author = 'Rubato'
  s.homepage = 'https://github.com/keepitmello/Rubato'
  s.platforms = { :ios => '18.0' }
  s.source = { :path => '.' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.frameworks = 'AVFoundation'
  s.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES' }
  s.source_files = '**/*.swift'
end
